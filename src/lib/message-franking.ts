/**
 * Message franking (OneHookBackend/docs/message-franking.md §3): proving who sent a chat message and
 * what it said, without the server reading it.
 *
 * Every message sent from this app carries a commitment, a keyed hash of the exact plaintext bytes:
 *
 *   label        = "onehook/franking/v1"
 *   frankingKey  = HKDF-SHA256(IKM = contentKey, salt = empty, info = UTF8(label), L = 32)
 *   commitment   = HMAC-SHA256(frankingKey,
 *                    UTF8(label) || 0x00 || UTF8(matchId) || 0x00 || UTF8(senderId) || 0x00 || plaintext)
 *
 * `contentKey` is the wire-v2 per-message AES key (`sealV2` / `openV2` in chat-wire-v2.ts), so every
 * device that can open the message can derive the franking key; it is never stored in the message. A
 * recipient recomputes the commitment on opening the message and, when it matches `Message.commitment`,
 * keeps the plaintext BYTES and the franking key with the message ({@link FrankingMaterial}). Revealing
 * both later lets the Chat service (`CertifyMessages`, message-certify.ts) check them against the stored
 * commitment and sign a certificate for Mr OneHook or a report.
 *
 * Byte preservation: `plaintext` here is always the exact bytes that were sealed (frame byte included).
 * Nothing on the way from decrypt to proof may trim, normalise, re-encode or re-serialise them: the
 * decoded string the chat displays is a separate value.
 *
 * Shared vectors: `onehook-api-client/fixtures/message-franking-vectors.json` (src/tests/message-franking.test.ts).
 */

export const FRANKING_LABEL = 'onehook/franking/v1';
const FRANKING_KEY_BYTES = 32;
/** A commitment is 32 bytes, so 43 unpadded base64url characters. */
const COMMITMENT_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * What a verified message keeps so it can be certified later: the exact sealed bytes and the franking
 * key. Held only in memory with the decrypted message (the web app has no message store on disk).
 */
export interface FrankingMaterial {
  /** The exact plaintext bytes the sender sealed and committed to. */
  plaintext: Uint8Array;
  /** HKDF-SHA256 of the message's content key (32 bytes). */
  frankingKey: Uint8Array;
}

function subtle(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) {
    throw new Error(
      'Message encryption is unavailable: this environment has no Web Crypto API (a secure HTTPS context is required).'
    );
  }
  return api;
}

const utf8 = (value: string) => new TextEncoder().encode(value);

/** Unpadded base64url (RFC 4648 §5). */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes unpadded (or padded) base64url. @throws for characters outside the alphabet. */
export function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) throw new Error('Not base64url.');
  const b64 = value.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Standard base64 with padding (the `plaintext` of a proof). */
export function toStandardBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Compares two byte strings in time that depends only on their lengths. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** frankingKey = HKDF-SHA256(contentKey, salt = empty, info = "onehook/franking/v1", 32 bytes). */
export async function deriveFrankingKey(contentKey: Uint8Array): Promise<Uint8Array> {
  const ikm = await subtle().importKey('raw', contentKey as unknown as ArrayBuffer, 'HKDF', false, ['deriveBits']);
  const bits = await subtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(FRANKING_LABEL) },
    ikm,
    FRANKING_KEY_BYTES * 8
  );
  return new Uint8Array(bits);
}

/** The HMAC input: UTF8(label) 0x00 UTF8(matchId) 0x00 UTF8(senderId) 0x00 plaintext. */
function commitmentInput(matchId: string, senderId: string, plaintext: Uint8Array): Uint8Array {
  const parts = [utf8(FRANKING_LABEL), utf8(matchId), utf8(senderId)];
  const length = parts.reduce((n, p) => n + p.length + 1, 0) + plaintext.length;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
    out[offset] = 0x00;
    offset += 1;
  }
  out.set(plaintext, offset);
  return out;
}

/** The raw 32-byte commitment. */
export async function commitmentBytes(
  frankingKey: Uint8Array,
  matchId: string,
  senderId: string,
  plaintext: Uint8Array
): Promise<Uint8Array> {
  const key = await subtle().importKey(
    'raw',
    frankingKey as unknown as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await subtle().sign('HMAC', key, commitmentInput(matchId, senderId, plaintext) as unknown as ArrayBuffer);
  return new Uint8Array(mac);
}

/** The commitment as it travels (`sendMessage(commitment)`, `Message.commitment`): 43 base64url characters. */
export async function computeCommitment(
  frankingKey: Uint8Array,
  matchId: string,
  senderId: string,
  plaintext: Uint8Array
): Promise<string> {
  return toBase64Url(await commitmentBytes(frankingKey, matchId, senderId, plaintext));
}

/**
 * Franks a message being sent: the franking key from its content key, and the commitment to the exact
 * bytes that were sealed.
 */
export async function frankMessage(
  contentKey: Uint8Array,
  matchId: string,
  senderId: string,
  plaintext: Uint8Array
): Promise<{ commitment: string; franking: FrankingMaterial }> {
  const frankingKey = await deriveFrankingKey(contentKey);
  const commitment = await computeCommitment(frankingKey, matchId, senderId, plaintext);
  return { commitment, franking: { plaintext, frankingKey } };
}

/**
 * Checks a received message: recomputes the commitment from the opened bytes, the message's REAL
 * `senderId` (as the server stored it, never the UI's `'me'`) and the `matchId`, and compares it with
 * `Message.commitment` in constant time.
 *
 * @returns the material to keep with the message when it matches; `null` when the commitment is
 *          missing, malformed or different (the message still displays, but it is not verifiable).
 */
export async function verifyCommitment(input: {
  contentKey: Uint8Array;
  matchId: string;
  senderId: string;
  plaintext: Uint8Array;
  commitment: string | null | undefined;
}): Promise<FrankingMaterial | null> {
  const { commitment } = input;
  if (typeof commitment !== 'string' || !COMMITMENT_PATTERN.test(commitment)) return null;
  if (!input.matchId || !input.senderId) return null;
  const expected = fromBase64Url(commitment);
  const frankingKey = await deriveFrankingKey(input.contentKey);
  const actual = await commitmentBytes(frankingKey, input.matchId, input.senderId, input.plaintext);
  return constantTimeEqual(actual, expected) ? { plaintext: input.plaintext, frankingKey } : null;
}

/** SHA-256 of file bytes as unpadded base64url: the attachment envelope's `sha256`. */
export async function sha256Base64Url(bytes: Uint8Array): Promise<string> {
  const digest = await subtle().digest('SHA-256', bytes as unknown as ArrayBuffer);
  return toBase64Url(new Uint8Array(digest));
}
