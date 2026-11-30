/**
 * Canonical evidence-bundle format, version 2, for the web client (OneHook moderation Phase 2 with
 * message franking: OneHookBackend/docs/message-franking.md §8).
 *
 * The bundle no longer carries text the app wrote. It carries the Chat service's message certificates
 * (`CertifyMessages`, `purpose: "report"`) for the evidence window, unchanged, so a reporter cannot make
 * up messages or change what someone said. iOS, Android and web MUST all produce BYTE-IDENTICAL
 * canonical JSON so the SHA-256 the client declares at presign matches the hash the portal recomputes
 * on complete and the admin viewer recomputes on read.
 *
 * This is the web port of the portal reference implementation
 * (OneHookAdminPortal/features/moderation/api/evidence-bundle.ts). The ONLY difference is hashing:
 * the browser has no `node:crypto`, so SHA-256 is computed with the Web Crypto API (SubtleCrypto)
 * and is therefore asynchronous. The golden fixtures ship in `saha-equation-admin-portal-client`
 * (`contract-fixtures/moderation/bundle-*.json`) and are the test vectors
 * (src/tests/report-evidence-bundle.test.ts).
 *
 * CANONICAL RULES (identical across platforms; features/moderation/README.md "Canonical bundle format,
 * version 2"):
 *  - UTF-8 JSON, NO whitespace anywhere.
 *  - Keys in THIS order: {"v":2,"reportId":…,"conversationId":…,"window":{"maxMessages":…,"maxDays":…},
 *    "certificates":[…]}. No `messages`, no `attachments` (version 1 is removed).
 *  - `v`, `window.maxMessages`, `window.maxDays` are JSON numbers.
 *  - `certificates` are the `CertifyMessages` certificate strings, unchanged, in the order they were
 *    certified (oldest chunk first). Never re-sorted.
 *  - String escaping: escape only `"` and `\`; control chars < 0x20 use `\b \f \n \r \t`, any other is
 *    `\u00XX` with LOWERCASE hex; do NOT escape '/', non-ASCII (raw UTF-8) or DEL (0x7f).
 */

/** The evidence window (docs/MODERATION.md §9.3): last 200 messages OR 30 days, whichever is smaller. */
export const EVIDENCE_WINDOW = { maxMessages: 200, maxDays: 30 } as const;

/** Bundle format version. Version 1 (plain-text messages) is removed. */
export const BUNDLE_VERSION = 2 as const;

export interface EvidenceWindow {
  maxMessages: number;
  maxDays: number;
}

export interface EvidenceBundle {
  v: typeof BUNDLE_VERSION;
  reportId: string;
  conversationId: string;
  window: EvidenceWindow;
  /** Chat message certificates (compact JWS), in certification order. */
  certificates: string[];
}

export interface BundleInput {
  reportId: string;
  conversationId: string;
  /** Chat message certificates (`purpose: "report"`), in certification order. */
  certificates: readonly string[];
  /** Defaults to EVIDENCE_WINDOW. */
  window?: EvidenceWindow;
}

const HEX = '0123456789abcdef';

/**
 * Escape a string per the canonical rules and wrap it in double quotes. Deliberately hand-written
 * (not JSON.stringify) so the contract is explicit and does not depend on any engine's escaping
 * choices; iOS / Android / the portal implement the identical routine.
 */
export function escapeCanonicalString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const u = s.charCodeAt(i);
    if (c === '"') out += '\\"';
    else if (c === '\\') out += '\\\\';
    else if (u === 0x08) out += '\\b';
    else if (u === 0x09) out += '\\t';
    else if (u === 0x0a) out += '\\n';
    else if (u === 0x0c) out += '\\f';
    else if (u === 0x0d) out += '\\r';
    else if (u < 0x20) out += '\\u00' + HEX[(u >> 4) & 0xf] + HEX[u & 0xf];
    else out += c;
  }
  return out + '"';
}

/** Build the fully-formed bundle object. Certificates keep their order. */
export function buildBundle(input: BundleInput): EvidenceBundle {
  return {
    v: BUNDLE_VERSION,
    reportId: input.reportId,
    conversationId: input.conversationId,
    window: input.window
      ? { maxMessages: input.window.maxMessages, maxDays: input.window.maxDays }
      : { ...EVIDENCE_WINDOW },
    certificates: [...input.certificates],
  };
}

function isBundle(x: BundleInput | EvidenceBundle): x is EvidenceBundle {
  return (x as EvidenceBundle).v === BUNDLE_VERSION && 'window' in x && !!(x as EvidenceBundle).window;
}

/** The canonical JSON string (what gets hashed and uploaded). */
export function canonicalString(input: BundleInput | EvidenceBundle): string {
  const b = isBundle(input) ? input : buildBundle(input);
  const esc = escapeCanonicalString;
  const window = `{"maxMessages":${b.window.maxMessages},"maxDays":${b.window.maxDays}}`;
  const certificates = b.certificates.map((c) => esc(c)).join(',');
  return (
    `{"v":${BUNDLE_VERSION}` +
    `,"reportId":${esc(b.reportId)}` +
    `,"conversationId":${esc(b.conversationId)}` +
    `,"window":${window}` +
    `,"certificates":[${certificates}]}`
  );
}

/** Canonical bytes (UTF-8). This is exactly what the client PUTs to S3. */
export function canonicalBytes(input: BundleInput | EvidenceBundle): Uint8Array {
  return new TextEncoder().encode(canonicalString(input));
}

/** Byte length of the canonical bundle (the sizeBytes a client declares at presign). */
export function canonicalByteLength(input: BundleInput | EvidenceBundle): number {
  return canonicalBytes(input).length;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += HEX[(b >> 4) & 0xf] + HEX[b & 0xf];
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Convert a 64-char lowercase hex SHA-256 to the base64 S3 checksum header value. */
export function hexToBase64(hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('sha256 must be 64 lowercase hex chars');
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  return bytesToBase64(bytes);
}

function subtle(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) {
    throw new Error(
      'Evidence hashing is unavailable: this environment has no Web Crypto API (a secure HTTPS context is required).'
    );
  }
  return api;
}

/** Raw SHA-256 digest of the canonical bytes. */
export async function bundleSha256(input: BundleInput | EvidenceBundle): Promise<Uint8Array> {
  const bytes = canonicalBytes(input);
  const digest = await subtle().digest('SHA-256', bytes as unknown as ArrayBuffer);
  return new Uint8Array(digest);
}

/** SHA-256 of the canonical bytes, lowercase hex (the `sha256` field at presign). */
export async function bundleSha256Hex(input: BundleInput | EvidenceBundle): Promise<string> {
  return bytesToHex(await bundleSha256(input));
}

/** SHA-256 of the canonical bytes, base64 (the x-amz-checksum-sha256 header value S3 enforces). */
export async function bundleSha256Base64(input: BundleInput | EvidenceBundle): Promise<string> {
  return bytesToBase64(await bundleSha256(input));
}
