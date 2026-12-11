/**
 * The account-history key as stored IN a passkey (WebAuthn `largeBlob`). ONE format on web, iOS and
 * Android (OneHookBackend docs/history-restore-plan.md §3).
 *
 * Why the key is stored in the passkey: tested on iOS 27 / macOS 26 (2026-12), the largeBlob is stored
 * data that iCloud Keychain syncs unchanged: written by the app on the iPhone, it read back identically
 * in Safari and Chrome on the Mac. It is NOT carried over a QR (hybrid) sign-in.
 *
 * Blob (UTF-8 JSON): {"v":1,"u":userId,"e":epoch,"k":keyId,"p":base64(PKCS#8 private key)}
 *   Protected by the passkey itself: the provider's end-to-end encryption plus user verification.
 *   Before use the key is checked against the account's public history key (adoptHistoryKey).
 *
 * Limit: the encoded blob must stay below 1 KB, so a format change can never push it past what
 * providers accept. The encoder refuses anything larger.
 */

export const HISTORY_BLOB_VERSION = 1;
/** The encoded blob must be smaller than this many bytes. */
export const HISTORY_BLOB_MAX_BYTES = 1024;
/** The decoder reads blobs up to this size (same on iOS and Android); only the encoder enforces 1 KB. */
export const HISTORY_BLOB_MAX_DECODE_BYTES = 4096;

export interface HistoryKeyBlob {
  userId: string;
  epoch: number;
  keyId: string;
  pkcs8: Uint8Array;
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(text: string): Uint8Array | null {
  try {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Encodes the blob. Throws when the result would be 1 KB or more. */
export function encodeHistoryKeyBlob(blob: HistoryKeyBlob): Uint8Array {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ v: HISTORY_BLOB_VERSION, u: blob.userId, e: blob.epoch, k: blob.keyId, p: toB64(blob.pkcs8) })
  );
  assertBlobSize(bytes);
  return bytes;
}

/** Throws when an encoded blob is 1 KB or more. */
export function assertBlobSize(bytes: Uint8Array): void {
  if (bytes.length >= HISTORY_BLOB_MAX_BYTES) {
    throw new Error(`The stored key is too large (${bytes.length} bytes, the limit is under ${HISTORY_BLOB_MAX_BYTES}).`);
  }
}

/** The blob a passkey returned, or null when it is absent, foreign or malformed. Never throws. */
export function decodeHistoryKeyBlob(bytes: Uint8Array | null | undefined): HistoryKeyBlob | null {
  if (!bytes || bytes.length === 0 || bytes.length > HISTORY_BLOB_MAX_DECODE_BYTES) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (o.v !== HISTORY_BLOB_VERSION) return null;
    const { u, e, k, p } = o;
    if (typeof u !== 'string' || !u || typeof k !== 'string' || !k || typeof p !== 'string') return null;
    if (typeof e !== 'number' || !Number.isInteger(e) || e < 1) return null;
    const pkcs8 = fromB64(p);
    if (!pkcs8 || pkcs8.length < 32) return null;
    return { userId: u, epoch: e, keyId: k, pkcs8 };
  } catch {
    return null;
  }
}
