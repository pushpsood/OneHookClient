/**
 * Reading and writing the history key stored IN a passkey (WebAuthn `largeBlob`, history-key-blob.ts).
 *
 * Only `largeBlob` is ever requested: sign-in and restore read it, a targeted prompt writes it. PRF is
 * not used (OneHookBackend docs/history-restore-plan.md §2).
 *
 * The output is bound to the RP ID, so `localhost` can't read what production stored.
 */

/** The relying party every OneHook passkey belongs to (also on subdomains such as www). */
const RP_ID = 'onehook.club';

function toBytes(value: ArrayBuffer | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

/** base64url, the encoding WebAuthn uses for credential ids. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * True when this device can create a passkey itself (Touch ID, Face ID, Windows Hello, Android).
 * Creation is offered only then, so the browser never falls back to its "use a phone" QR screen.
 */
export async function canCreatePasskeyHere(): Promise<boolean> {
  const pk = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential as
    | { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> }
    | undefined;
  if (!pk || typeof pk.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') return false;
  try {
    return (await pk.isUserVerifyingPlatformAuthenticatorAvailable()) === true;
  } catch {
    return false;
  }
}

/** What one passkey prompt returned: which passkey, and the data stored in it. */
export interface PasskeyRead {
  credentialId: string;
  blob: Uint8Array | null;
}

function readBlob(assertion: PublicKeyCredential): Uint8Array | null {
  const results = assertion.getClientExtensionResults() as { largeBlob?: { blob?: ArrayBuffer | Uint8Array } };
  const blob = results?.largeBlob?.blob;
  return blob ? toBytes(blob) : null;
}

function allowList(ids: readonly string[]) {
  return ids.map((id) => ({ id: fromBase64Url(id) as unknown as ArrayBuffer, type: 'public-key' as const }));
}

/**
 * One prompt that reads the stored key from one of `allowCredentialIds`. The list must not be empty:
 * an empty list would show the browser's picker for any passkey, or a QR screen. Null when the member
 * cancelled or nothing could answer.
 */
export async function readPasskey(allowCredentialIds: readonly string[]): Promise<PasskeyRead | null> {
  if (allowCredentialIds.length === 0) return null;
  if (typeof navigator === 'undefined' || !navigator.credentials?.get) return null;
  const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32));
  try {
    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: challenge as unknown as ArrayBuffer,
        rpId: RP_ID,
        allowCredentials: allowList(allowCredentialIds),
        userVerification: 'required',
        extensions: { largeBlob: { read: true } },
      } as PublicKeyCredentialRequestOptions,
    })) as PublicKeyCredential | null;
    if (!assertion) return null;
    return { credentialId: toBase64Url(new Uint8Array(assertion.rawId)), blob: readBlob(assertion) };
  } catch {
    return null;
  }
}

/**
 * What a write did:
 *  - `written`: the passkey confirmed it stored the key;
 *  - `unsupported`: the passkey answered but its provider can't store data;
 *  - `cancelled`: the member closed the prompt (or the passkey isn't here);
 *  - `failed`: anything else.
 */
export type PasskeyWriteResult = 'written' | 'unsupported' | 'cancelled' | 'failed';

/**
 * One prompt that stores `blob` in one passkey. `credentialIds` is normally one id (targeted, no
 * picker); several ids give a picker limited to them. Never call it with an empty list.
 * Returns the outcome and which passkey answered.
 */
export async function writePasskey(
  credentialIds: string | readonly string[],
  blob: Uint8Array
): Promise<{ result: PasskeyWriteResult; credentialId: string | null }> {
  const ids = typeof credentialIds === 'string' ? [credentialIds] : [...credentialIds];
  if (ids.length === 0) return { result: 'failed', credentialId: null };
  if (typeof navigator === 'undefined' || !navigator.credentials?.get) return { result: 'failed', credentialId: null };
  const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32));
  try {
    const assertion = (await navigator.credentials.get({
      publicKey: {
        challenge: challenge as unknown as ArrayBuffer,
        rpId: RP_ID,
        allowCredentials: allowList(ids),
        userVerification: 'required',
        extensions: { largeBlob: { write: blob as unknown as ArrayBuffer } },
      } as PublicKeyCredentialRequestOptions,
    })) as PublicKeyCredential | null;
    if (!assertion) return { result: 'cancelled', credentialId: null };
    const credentialId = toBase64Url(new Uint8Array(assertion.rawId));
    const written = (assertion.getClientExtensionResults() as { largeBlob?: { written?: boolean } }).largeBlob?.written === true;
    return { result: written ? 'written' : 'unsupported', credentialId };
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === 'NotAllowedError' || name === 'AbortError') return { result: 'cancelled', credentialId: null };
    if (name === 'NotSupportedError') return { result: 'unsupported', credentialId: ids.length === 1 ? ids[0] : null };
    return { result: 'failed', credentialId: null };
  }
}
