/**
 * Chrome's Immediate UI mode for the "Sign in" button (https://developer.chrome.com/docs/identity/immediate-ui-mode).
 *
 * A WebAuthn get with `uiMode: 'immediate'` shows Chrome's small login dialog only when this device
 * has a passkey (or saved password) for the site. When it has none, Chrome rejects with
 * NotAllowedError without showing anything, so "Sign in" can try the passkey without ever opening the
 * full passkey window (with its "use a phone" QR code) for a member whose passkey is elsewhere.
 *
 * Chrome's rules for an immediate request: it must follow a user gesture (the Sign in click; the call
 * does not consume the activation), `allowCredentials` must be empty (a non-empty list is rejected to
 * prevent cross-session tracking), and `signal` cannot be used.
 */

/** True when this browser supports immediate mediation (`immediateGet`). Never throws. */
export async function supportsImmediatePasskey(): Promise<boolean> {
  try {
    const pkc = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential as
      | { getClientCapabilities?: () => Promise<Record<string, unknown> | null | undefined> }
      | undefined;
    if (typeof pkc?.getClientCapabilities !== 'function') return false;
    const capabilities = await pkc.getClientCapabilities();
    return capabilities?.immediateGet === true;
  } catch {
    return false;
  }
}

/**
 * The request options as an immediate request: `uiMode: 'immediate'`, no `publicKey.allowCredentials`
 * and no `signal`. Options without `publicKey` (not a passkey request) are returned unchanged.
 */
export function toImmediateRequest(options?: CredentialRequestOptions): CredentialRequestOptions | undefined {
  if (!options?.publicKey) return options;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { allowCredentials, ...publicKey } = options.publicKey;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { signal, ...rest } = options;
  // `uiMode` is not in TypeScript's DOM types yet.
  return { ...rest, publicKey, uiMode: 'immediate' } as CredentialRequestOptions;
}

/**
 * Runs `fn` with every `navigator.credentials.get` it makes turned into an immediate request (see
 * {@link toImmediateRequest}), then restores the original `get`, whether `fn` succeeds or throws.
 *
 * Why a wrapper: the passkey sign-in goes through Amplify (`signIn` with USER_AUTH / WEB_AUTHN), which
 * calls `navigator.credentials.get({ publicKey })` itself and has no option for `uiMode`. Calling
 * Cognito directly instead would mean re-implementing Amplify's token caching, sign-in state and Hub
 * events, which the rest of the app reads the session from. Amplify looks `navigator.credentials.get`
 * up at call time, so overriding it on the container for this one call is enough. Dropping
 * `allowCredentials` is safe: Cognito still checks that the returned credential belongs to the
 * account it issued the challenge for.
 */
export async function withImmediateMediation<T>(
  fn: () => Promise<T>,
  credentials: CredentialsContainer | undefined = typeof navigator !== 'undefined' ? navigator.credentials : undefined
): Promise<T> {
  if (!credentials || typeof credentials.get !== 'function') return fn();
  const hadOwnGet = Object.prototype.hasOwnProperty.call(credentials, 'get');
  const original = credentials.get;
  credentials.get = (options?: CredentialRequestOptions) => original.call(credentials, toImmediateRequest(options));
  try {
    return await fn();
  } finally {
    if (hadOwnGet) credentials.get = original;
    else delete (credentials as { get?: unknown }).get;
  }
}
