/**
 * Reads the history key stored in a passkey (largeBlob, history-key-blob.ts) in the SAME prompt as
 * signing in, and asks for largeBlob support when creating one, so one Face ID / Touch ID both signs in
 * and restores message history.
 *
 * Amplify builds the WebAuthn requests itself, so `navigator.credentials.get` / `.create` are wrapped
 * for the duration of the call. Sign-in adds `largeBlob: {read: true}`; creation adds
 * `largeBlob: {support: "preferred"}`. Nothing else is requested. What the passkey returned is kept IN
 * MEMORY ONLY until the unlock ladder takes it, and is removed from what Amplify sends to Cognito.
 * Over QR (hybrid) the stored key doesn't come back; then the ladder offers the QR transfer.
 */
import { toBase64Url } from './passkey-blob';

export interface CapturedSignIn {
  /** base64url credential id of the passkey used to sign in. */
  credentialId: string;
  /** The largeBlob the passkey holds, when it returned one. */
  blob: Uint8Array | null;
  at: number;
}

export interface CreatedPasskey {
  credentialId: string;
  /** `largeBlob.supported` from creation: false means the provider can't store the key. */
  largeBlobSupported?: boolean;
}

/** A captured value older than this is dropped (it is only meant for the sign-in that produced it). */
const MAX_AGE_MS = 5 * 60_000;
let captured: CapturedSignIn | null = null;
let created: CreatedPasskey | null = null;

export function rememberSignInPasskey(value: CapturedSignIn | null): void {
  captured = value;
}

/** Hands over (and forgets) what the latest passkey sign-in returned. */
export function takeSignInPasskey(now = Date.now()): CapturedSignIn | null {
  const value = captured;
  captured = null;
  return value && now - value.at <= MAX_AGE_MS ? value : null;
}

/** The credential id of the latest passkey sign-in, without taking it. */
export function peekSignInCredentialId(now = Date.now()): string | null {
  return captured && now - captured.at <= MAX_AGE_MS ? captured.credentialId : null;
}

/** The passkey created during the last `withPasskeyCapture` call, if any (taken once). */
export function takeCreatedPasskey(): CreatedPasskey | null {
  const value = created;
  created = null;
  return value;
}

function withExtension<T extends { extensions?: AuthenticationExtensionsClientInputs }>(
  publicKey: T,
  kind: 'get' | 'create'
): T {
  const ext = (publicKey.extensions ?? {}) as Record<string, unknown>;
  const added = kind === 'get' ? { largeBlob: { read: true } } : { largeBlob: { support: 'preferred' } };
  return { ...publicKey, extensions: { ...ext, ...added } } as T;
}

function withoutExtensions<T extends { extensions?: AuthenticationExtensionsClientInputs }>(publicKey: T): T {
  const { extensions: _extensions, ...rest } = publicKey;
  return rest as T;
}

const asBytes = (v: ArrayBuffer | Uint8Array | undefined | null): Uint8Array | null =>
  v ? (v instanceof Uint8Array ? v : new Uint8Array(v)) : null;

/**
 * Hides the stored key from whoever reads the credential next. Amplify serializes
 * `getClientExtensionResults()` into the response it sends to Cognito; the history key must never
 * leave this device, so only the other extension results are passed on.
 */
export function hideSecretExtensionResults(credential: Credential | null): void {
  const pk = credential as PublicKeyCredential | null;
  if (!pk || typeof pk.getClientExtensionResults !== 'function') return;
  const original = pk.getClientExtensionResults.bind(pk);
  try {
    Object.defineProperty(pk, 'getClientExtensionResults', {
      configurable: true,
      value: () => {
        const { largeBlob: _largeBlob, ...rest } = original() as Record<string, unknown>;
        return rest as AuthenticationExtensionsClientOutputs;
      },
    });
  } catch {
    /* a frozen credential: ArrayBuffers serialize to {} anyway */
  }
}

/** The credential id and stored blob of a sign-in assertion; null without a credential id. */
export function signInFromCredential(credential: Credential | null): CapturedSignIn | null {
  const pk = credential as PublicKeyCredential | null;
  if (!pk || !pk.rawId) return null;
  let blob: Uint8Array | null = null;
  try {
    const results = pk.getClientExtensionResults?.() as { largeBlob?: { blob?: ArrayBuffer | Uint8Array } } | undefined;
    blob = asBytes(results?.largeBlob?.blob);
  } catch {
    blob = null;
  }
  return { credentialId: toBase64Url(new Uint8Array(pk.rawId)), blob, at: Date.now() };
}

function createdFromCredential(credential: Credential | null): CreatedPasskey | null {
  const pk = credential as PublicKeyCredential | null;
  if (!pk || !pk.rawId) return null;
  let supported: boolean | undefined;
  try {
    const results = pk.getClientExtensionResults?.() as { largeBlob?: { supported?: boolean } } | undefined;
    supported = typeof results?.largeBlob?.supported === 'boolean' ? results.largeBlob.supported : undefined;
  } catch {
    supported = undefined;
  }
  return { credentialId: toBase64Url(new Uint8Array(pk.rawId)), largeBlobSupported: supported };
}

const isNotAllowed = (error: unknown) => (error as { name?: string })?.name === 'NotAllowedError';

/**
 * Runs `fn` (an Amplify passkey sign-in or registration) with largeBlob added to the WebAuthn requests
 * it makes, and remembers what the passkey returned. A sign-in that fails with NotAllowedError is tried
 * once more without extensions, for providers that fail the ceremony because of them. Restores the
 * originals afterwards.
 */
export async function withPasskeyCapture<T>(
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
      if (!options?.publicKey) return originalGet.call(credentials, options);
      let result: Credential | null;
      try {
        result = await originalGet.call(credentials, { ...options, publicKey: withExtension(options.publicKey, 'get') });
      } catch (error) {
        if (!isNotAllowed(error)) throw error;
        result = await originalGet.call(credentials, { ...options, publicKey: withoutExtensions(options.publicKey) });
      }
      const signIn = signInFromCredential(result);
      if (signIn) rememberSignInPasskey(signIn);
      hideSecretExtensionResults(result);
      return result;
    };
  }
  if (typeof originalCreate === 'function') {
    credentials.create = async (options?: CredentialCreationOptions) => {
      const result = await originalCreate.call(
        credentials,
        options?.publicKey ? { ...options, publicKey: withExtension(options.publicKey, 'create') } : options
      );
      created = createdFromCredential(result);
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
