/**
 * Sign in with Apple JS, in a popup on this page.
 *
 * Returns Apple's identity token (a signed JWT whose `aud` is the Services ID) and the one-time
 * authorization code from the same ceremony. The backend verifies the token (signature, issuer,
 * pinned audience) and matches its `sub` against the account's `custom:apple_id`; the code is
 * optional and only lets Identity keep a revocable Apple grant.
 *
 * The Cognito Hosted UI is not used, so no user-pool domain or Apple IdP federation is involved.
 *
 * Apple only runs this on a domain and return URL registered for the Services ID (never localhost),
 * and the Services ID must be one of the backend's accepted Apple audiences (`APPLE_CLIENT_ID`).
 */

const APPLE_SCRIPT_URL = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
const APPLE_SCRIPT_ID = 'apple-sign-in-js';

export interface AppleSignInResult {
  idToken: string;
  authorizationCode?: string;
}

interface AppleSignInResponse {
  authorization?: { id_token?: string; code?: string; state?: string };
}

interface AppleIdAuthApi {
  init: (options: {
    clientId: string;
    scope: string;
    redirectURI: string;
    state?: string;
    usePopup: boolean;
  }) => void;
  signIn: () => Promise<AppleSignInResponse>;
}

declare global {
  interface Window {
    AppleID?: { auth?: AppleIdAuthApi };
  }
}

let popupActive = false;
let scriptPromise: Promise<AppleIdAuthApi> | null = null;

function loadAppleSignInJs(): Promise<AppleIdAuthApi> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Apple sign-in is only available in a browser.'));
  }

  const existing = window.AppleID?.auth;
  if (existing) return Promise.resolve(existing);

  if (!scriptPromise) {
    scriptPromise = new Promise<AppleIdAuthApi>((resolve, reject) => {
      const script = document.createElement('script');
      script.id = APPLE_SCRIPT_ID;
      script.src = APPLE_SCRIPT_URL;
      script.async = true;
      const timeout = window.setTimeout(() => reject(new Error('Could not reach Apple sign-in.')), 15000);
      script.onload = () => {
        window.clearTimeout(timeout);
        const api = window.AppleID?.auth;
        if (api) resolve(api);
        else reject(new Error('Apple sign-in failed to initialise.'));
      };
      script.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Could not reach Apple sign-in.'));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      document.getElementById(APPLE_SCRIPT_ID)?.remove();
      scriptPromise = null;
      throw error;
    });
  }

  return scriptPromise;
}

function randomState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Apple rejects with `{ error: 'popup_closed_by_user' }` (or `user_cancelled_authorize`) on cancel. */
function appleErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'error' in error) return String((error as { error: unknown }).error);
  return '';
}

/**
 * Opens Sign in with Apple in a popup and resolves with the identity token and authorization code.
 *
 * Rejects with "Apple sign-in was cancelled." when the member closes the popup, and never resolves
 * without a real identity token.
 */
export async function requestAppleIdToken(servicesId: string, redirectUri: string): Promise<AppleSignInResult> {
  if (!servicesId || !redirectUri) {
    throw new Error('Sign in with Apple is not set up for this site yet. Sign in with your phone number or email.');
  }

  if (popupActive) throw new Error('Finish the open Apple sign-in window first.');
  popupActive = true;
  try {
    const auth = window.AppleID?.auth ?? await loadAppleSignInJs();
    return await openApplePopup(auth, servicesId, redirectUri);
  } finally {
    popupActive = false;
  }
}

async function openApplePopup(appleAuth: AppleIdAuthApi, servicesId: string, redirectUri: string): Promise<AppleSignInResult> {
  const state = randomState();
  appleAuth.init({ clientId: servicesId, scope: 'name email', redirectURI: redirectUri, state, usePopup: true });

  let response: AppleSignInResponse;
  try {
    response = await appleAuth.signIn();
  } catch (error) {
    const code = appleErrorCode(error);
    if (code === 'popup_closed_by_user' || code === 'user_cancelled_authorize') {
      throw new Error('Apple sign-in was cancelled.');
    }
    if (code === 'popup_blocked_by_browser') {
      throw new Error('Apple sign-in could not be opened. Allow pop-ups for this site, then try again.');
    }
    throw new Error('Apple sign-in failed. Please try again.');
  }

  const authorization = response?.authorization;
  if (typeof authorization?.id_token !== 'string' || !authorization.id_token.trim()) {
    throw new Error('Apple did not return an identity token.');
  }
  if (authorization.state !== state) {
    throw new Error('Apple sign-in failed. Please try again.');
  }
  return {
    idToken: authorization.id_token,
    ...(authorization.code ? { authorizationCode: authorization.code } : {}),
  };
}
