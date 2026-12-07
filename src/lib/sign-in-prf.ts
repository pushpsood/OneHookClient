/**
 * Asks a passkey for the history key stored in it (largeBlob, history-key-blob.ts) and for its PRF value
 * in the SAME prompt as signing in, and asks for largeBlob support when creating one, so one Face ID /
 * Touch ID both signs in and restores message history.
 *
 * Amplify builds the WebAuthn requests itself, so `navigator.credentials.get` / `.create` are wrapped
 * for the duration of the call: the `prf` extension is added to the request and the result, when the
 * authenticator returned one, is kept IN MEMORY ONLY until the unlock ladder takes it
 * (`takeSignInPrf`). It is never stored or sent. Over QR (hybrid) some browsers don't carry PRF; then
 * nothing is captured and the ladder falls back to its prompted rungs and the QR transfer.
 */
import { PRF_SALT } from './history-key-prf';

export interface CapturedPrf {
  /** base64url credential id (a PRF copy's `wrapId` starts with it). */
  credentialId: string;
  /** The PRF value, when the passkey returned one. */
  secret: Uint8Array | null;
  /** The largeBlob the passkey holds, when it returned one (sign-in only). */
  blob?: Uint8Array | null;
  at: number;
}

/** A captured value older than this is dropped (it is only meant for the sign-in that produced it). */
const MAX_AGE_MS = 5 * 60_000;
let captured: CapturedPrf | null = null;

export function rememberSignInPrf(value: CapturedPrf | null): void {
  captured = value;
}

/** Hands over (and forgets) the PRF value from the latest passkey sign-in or creation. */
export function takeSignInPrf(now = Date.now()): CapturedPrf | null {
  const value = captured;
  captured = null;
  return value && now - value.at <= MAX_AGE_MS ? value : null;
}

/** Reads (without forgetting) the latest captured value: for sealing a just-created passkey. */
export function peekSignInPrf(credentialId: string, now = Date.now()): Uint8Array | null {
  return captured && captured.credentialId === credentialId && now - captured.at <= MAX_AGE_MS ? captured.secret : null;
}

/** Whether the passkey created in the last `withPrfCapture` call can store data (largeBlob). */
let lastCreatedLargeBlob: boolean | null = null;
export function takeCreatedLargeBlobSupport(): boolean | null {
  const v = lastCreatedLargeBlob;
  lastCreatedLargeBlob = null;
  return v;
}

export function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Sign-in: read the stored key and the PRF value. Creation: ask for largeBlob support and PRF. */
function withPrf<T extends { extensions?: AuthenticationExtensionsClientInputs }>(
  publicKey: T | undefined,
  kind: 'get' | 'create'
): T | undefined {
  if (!publicKey) return publicKey;
  const ext = (publicKey.extensions ?? {}) as Record<string, unknown>;
  const added =
    kind === 'get'
      ? { prf: { eval: { first: PRF_SALT } }, largeBlob: { read: true } }
      : { prf: { eval: { first: PRF_SALT } }, largeBlob: { support: 'preferred' } };
  return { ...publicKey, extensions: { ...ext, ...added } } as T;
}

const asBytes = (v: ArrayBuffer | Uint8Array | undefined | null): Uint8Array | null =>
  v ? (v instanceof Uint8Array ? v : new Uint8Array(v)) : null;

/**
 * Hides the PRF value and the stored blob from whoever reads the credential next. Amplify serializes
 * `getClientExtensionResults()` into the response it sends to Cognito; the PRF value and the history key
 * must never leave this device, so only the other extension results are passed on.
 */
export function hideSecretExtensionResults(credential: Credential | null): void {
  const pk = credential as PublicKeyCredential | null;
  if (!pk || typeof pk.getClientExtensionResults !== 'function') return;
  const original = pk.getClientExtensionResults.bind(pk);
  try {
    Object.defineProperty(pk, 'getClientExtensionResults', {
      configurable: true,
      value: () => {
        const { prf: _prf, largeBlob: _largeBlob, ...rest } = original() as Record<string, unknown>;
        return rest as AuthenticationExtensionsClientOutputs;
      },
    });
  } catch {
    /* a frozen credential: nothing we added is readable through JSON anyway (ArrayBuffers serialize to {}) */
  }
}

/** The PRF value and stored blob an assertion or a new credential carries; null when it has neither. */
export function prfFromCredential(credential: Credential | null): CapturedPrf | null {
  const pk = credential as PublicKeyCredential | null;
  if (!pk || typeof pk.getClientExtensionResults !== 'function' || !pk.rawId) return null;
  try {
    const results = pk.getClientExtensionResults() as {
      prf?: { results?: { first?: ArrayBuffer | Uint8Array } };
      largeBlob?: { blob?: ArrayBuffer | Uint8Array };
    };
    const first = asBytes(results?.prf?.results?.first);
    const secret = first && first.length >= 32 ? first : null;
    const blob = asBytes(results?.largeBlob?.blob);
    if (!secret && !blob) return null;
    return { credentialId: toBase64Url(new Uint8Array(pk.rawId)), secret, blob, at: Date.now() };
  } catch {
    return null;
  }
}

/**
 * Runs `fn` (an Amplify passkey sign-in or registration) with PRF added to every WebAuthn request it
 * makes, and remembers the value the passkey returned. Restores the originals afterwards.
 */
export async function withPrfCapture<T>(
  fn: () => Promise<T>,
  credentials: CredentialsContainer | undefined = typeof navigator !== 'undefined' ? navigator.credentials : undefined
): Promise<T> {
  if (!credentials) return fn();
  const own = {
    get: Object.prototype.hasOwnProperty.call(credentials, 'get'),
    create: Object.prototype.hasOwnProperty.call(credentials, 'create'),
  };
  const originalGet = credentials.get;
  const originalCreate = credentials.create;
  if (typeof originalGet === 'function') {
    credentials.get = async (options?: CredentialRequestOptions) => {
      const result = await originalGet.call(credentials, options?.publicKey ? { ...options, publicKey: withPrf(options.publicKey, 'get') } : options);
      const prf = prfFromCredential(result);
      if (prf) rememberSignInPrf(prf);
      hideSecretExtensionResults(result);
      return result;
    };
  }
  if (typeof originalCreate === 'function') {
    credentials.create = async (options?: CredentialCreationOptions) => {
      const result = await originalCreate.call(credentials, options?.publicKey ? { ...options, publicKey: withPrf(options.publicKey, 'create') } : options);
      // Some authenticators return PRF at creation; then no second prompt is needed for the PRF copy.
      const prf = prfFromCredential(result);
      lastCreatedId = (result as PublicKeyCredential | null)?.rawId ? toBase64Url(new Uint8Array((result as PublicKeyCredential).rawId)) : null;
      try {
        const ext = (result as PublicKeyCredential | null)?.getClientExtensionResults?.() as { largeBlob?: { supported?: boolean } } | undefined;
        lastCreatedLargeBlob = typeof ext?.largeBlob?.supported === 'boolean' ? ext.largeBlob.supported : null;
      } catch {
        lastCreatedLargeBlob = null;
      }
      if (prf) rememberSignInPrf(prf);
      hideSecretExtensionResults(result);
      return result;
    };
  }
  try {
    return await fn();
  } finally {
    if (own.get) credentials.get = originalGet;
    else delete (credentials as { get?: unknown }).get;
    if (own.create) credentials.create = originalCreate;
    else delete (credentials as { create?: unknown }).create;
  }
}

let lastCreatedId: string | null = null;
/** The credential id of the passkey created during the last `withPrfCapture` call, if any. */
export function takeCreatedCredentialId(): string | null {
  const id = lastCreatedId;
  lastCreatedId = null;
  return id;
}
