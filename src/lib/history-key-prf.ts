/**
 * The passkey (PRF) copy of the account-history key: ONE format on web, iOS and Android, so a passkey
 * made anywhere restores history everywhere (OneHookBackend docs/account-key-recovery.md §2.2).
 *
 *   PRF salt (WebAuthn `prf.eval.first`) = UTF-8 "onehook-ahk-prf-v1"
 *   info = UTF-8 "onehook-ahk-prf-wrap-v1\0" + keyId          (keyId: the epoch's history key id)
 *   wrapKey = HKDF-SHA256(ikm = PRF output, salt = empty, info) -> AES-256
 *   wrappedKey = base64( nonce(12) || AES-256-GCM(PKCS#8 private key, aad = info) || tag(16) )
 *
 * The PRF output never leaves the device; the server stores only `wrappedKey`.
 */

export const PRF_SALT = new TextEncoder().encode('onehook-ahk-prf-v1');
const INFO_PREFIX = 'onehook-ahk-prf-wrap-v1\u0000';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const MIN_PRF_BYTES = 32;

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('This browser has no Web Crypto.');
  return s;
}

export function prfInfo(keyId: string): Uint8Array {
  return new TextEncoder().encode(INFO_PREFIX + keyId);
}

async function wrapKey(prfOutput: Uint8Array, keyId: string, usage: KeyUsage): Promise<CryptoKey> {
  if (prfOutput.length < MIN_PRF_BYTES) throw new Error('The passkey did not return usable key material.');
  if (!keyId) throw new Error('A history key id is required.');
  const ikm = await subtle().importKey('raw', prfOutput as unknown as ArrayBuffer, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: prfInfo(keyId) as unknown as ArrayBuffer },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage]
  );
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Seals the PKCS#8 history private key to a passkey's PRF output. */
export async function sealHistoryKeyToPrf(
  pkcs8: Uint8Array,
  keyId: string,
  prfOutput: Uint8Array,
  nonce: Uint8Array = globalThis.crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
): Promise<string> {
  const key = await wrapKey(prfOutput, keyId, 'encrypt');
  const sealed = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv: nonce as unknown as ArrayBuffer, additionalData: prfInfo(keyId) as unknown as ArrayBuffer },
      key,
      pkcs8 as unknown as ArrayBuffer
    )
  );
  const out = new Uint8Array(nonce.length + sealed.length);
  out.set(nonce, 0);
  out.set(sealed, nonce.length);
  return toB64(out);
}

/** Opens a PRF copy back into the PKCS#8 history private key. Throws on a wrong passkey or key id. */
export async function openHistoryKeyFromPrf(wrappedKey: string, keyId: string, prfOutput: Uint8Array): Promise<Uint8Array> {
  const raw = fromB64(wrappedKey);
  if (raw.length <= NONCE_BYTES + TAG_BYTES) throw new Error('The stored passkey copy is malformed.');
  const key = await wrapKey(prfOutput, keyId, 'decrypt');
  return new Uint8Array(
    await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: raw.subarray(0, NONCE_BYTES) as unknown as ArrayBuffer,
        additionalData: prfInfo(keyId) as unknown as ArrayBuffer,
      },
      key,
      raw.subarray(NONCE_BYTES) as unknown as ArrayBuffer
    )
  );
}
