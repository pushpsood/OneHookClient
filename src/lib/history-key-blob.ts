/**
 * The account-history key as stored IN a passkey (WebAuthn `largeBlob`), and the ids of the per-device
 * passkey (PRF) copies kept on the server. ONE format on web, iOS and Android (OneHookBackend
 * docs/account-key-recovery.md §2.2).
 *
 * Why the key is stored in the passkey: tested on iOS 27 / macOS 26 (2026-12), an iCloud Keychain
 * passkey made by the iPhone app gives a DIFFERENT PRF value on each Apple device, so a PRF copy made on
 * the iPhone never opens on the Mac. The largeBlob, by contrast, is stored data that iCloud Keychain
 * syncs unchanged: written by the app on the iPhone, it read back identically in Safari and Chrome on the
 * Mac. It is NOT carried over a QR (hybrid) sign-in, where the PRF value is (computed on the phone).
 *
 * Blob (UTF-8 JSON): {"v":1,"u":userId,"e":epoch,"k":keyId,"p":base64(PKCS#8 private key)}
 *   Protected by the passkey itself: iCloud Keychain end-to-end encryption plus user verification.
 *   Before use the key is checked against the account's public history key (adoptHistoryKey).
 *
 * PRF copy id (`wrapId`): `<credentialId>~<8 random base64url chars>`, so one passkey can hold a copy
 * per device whose PRF value differs. The bare `<credentialId>` (one copy) is still read.
 */

export const HISTORY_BLOB_VERSION = 1;
/** Separates a passkey's credential id from the per-copy suffix in a PRF `wrapId`. */
export const PRF_COPY_SEPARATOR = '~';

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

export function encodeHistoryKeyBlob(blob: HistoryKeyBlob): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ v: HISTORY_BLOB_VERSION, u: blob.userId, e: blob.epoch, k: blob.keyId, p: toB64(blob.pkcs8) })
  );
}

/** The blob a passkey returned, or null when it is absent, foreign or malformed. Never throws. */
export function decodeHistoryKeyBlob(bytes: Uint8Array | null | undefined): HistoryKeyBlob | null {
  if (!bytes || bytes.length === 0 || bytes.length > 4096) return null;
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

/** A new PRF copy id for a passkey: `<credentialId>~<random>`. */
export function newPrfCopyId(credentialId: string): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(6));
  const suffix = toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${credentialId}${PRF_COPY_SEPARATOR}${suffix}`;
}

/** The passkey credential id a PRF `wrapId` belongs to (the part before `~`). */
export function credentialIdOfCopy(wrapId: string): string {
  const at = wrapId.indexOf(PRF_COPY_SEPARATOR);
  return at === -1 ? wrapId : wrapId.slice(0, at);
}
