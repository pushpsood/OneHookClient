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
  return withCredentialRequest(toImmediateRequest, fn, credentials);
}

/**
 * Runs `fn` with every `navigator.credentials.get` it makes rewritten by `transform`, then restores the
 * original `get`, whether `fn` succeeds or throws. Same reason as {@link withImmediateMediation}: the
 * passkey sign-in goes through Amplify, which builds the WebAuthn request itself.
 */
export async function withCredentialRequest<T>(
  transform: (options?: CredentialRequestOptions) => CredentialRequestOptions | undefined,
  fn: () => Promise<T>,
  credentials: CredentialsContainer | undefined = typeof navigator !== 'undefined' ? navigator.credentials : undefined
): Promise<T> {
  if (!credentials || typeof credentials.get !== 'function') return fn();
  const hadOwnGet = Object.prototype.hasOwnProperty.call(credentials, 'get');
  const original = credentials.get;
  credentials.get = (options?: CredentialRequestOptions) => original.call(credentials, transform(options));
  try {
    return await fn();
  } finally {
    if (hadOwnGet) credentials.get = original;
    else delete (credentials as { get?: unknown }).get;
  }
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(base64);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function sameBytes(a: BufferSource, b: Uint8Array): boolean {
  const view = a instanceof ArrayBuffer ? new Uint8Array(a) : new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  return view.length === b.length && view.every((byte, i) => byte === b[i]);
}

/**
 * A transform that keeps only the passkey `credentialId` (base64url) in `allowCredentials`, so the
 * browser asks for that one passkey. Cognito's list for the account normally contains it; if it
 * doesn't, the request is left unchanged rather than made unsatisfiable.
 */
export function restrictToCredential(credentialId: string | null) {
  return (options?: CredentialRequestOptions): CredentialRequestOptions | undefined => {
    const allowed = options?.publicKey?.allowCredentials;
    if (!credentialId || !options?.publicKey || !allowed?.length) return options;
    let wanted: Uint8Array;
    try {
      wanted = base64UrlToBytes(credentialId);
    } catch {
      return options;
    }
    const match = allowed.filter((entry) => sameBytes(entry.id, wanted));
    if (match.length === 0) return options;
    return { ...options, publicKey: { ...options.publicKey, allowCredentials: match } };
  };
}

/**
 * Whether this browser honours WebAuthn `hints` (e.g. `['hybrid']`: go straight to the QR code for a
 * phone or tablet). Only Chromium 128+ does (Chrome, Edge); Safari and Firefox ignore it and would show
 * their normal passkey list again. Chrome on iOS is WebKit, so it doesn't count.
 */
export function supportsCredentialHints(
  nav: { userAgent?: string; userAgentData?: { brands?: { brand: string; version: string }[] } } | undefined =
    typeof navigator !== 'undefined' ? (navigator as never) : undefined
): boolean {
  const brands = nav?.userAgentData?.brands;
  if (brands?.length) {
    const chromium = brands.find((b) => b.brand === 'Chromium' || b.brand === 'Google Chrome' || b.brand === 'Microsoft Edge');
    return !!chromium && Number.parseInt(chromium.version, 10) >= 128;
  }
  const ua = nav?.userAgent ?? '';
  if (/CriOS|FxiOS|EdgiOS|Firefox\//.test(ua)) return false;
  const match = /(?:Chrome|Chromium|Edg)\/(\d+)/.exec(ua);
  return !!match && Number.parseInt(match[1], 10) >= 128;
}

