import { peekSignInCredentialId, takeCreatedPasskey, withPasskeyCapture, type CreatedPasskey } from './sign-in-passkey';
import { rememberKnownPasskey } from './known-passkeys';
import { Amplify } from 'aws-amplify';
import {
  signIn,
  confirmSignIn,
  fetchAuthSession,
  fetchUserAttributes,
  signOut,
  associateWebAuthnCredential,
  listWebAuthnCredentials,
  deleteWebAuthnCredential,
  resetPassword,
  confirmResetPassword,
} from 'aws-amplify/auth';
import type { AuthWebAuthnCredential } from 'aws-amplify/auth';
import { IdentityApi } from '../api/identity';
import { requestGoogleIdToken } from './google-identity';
import { requestAppleIdToken } from './apple-identity';
import { appleRedirectUri, appleServicesId, googleClientId } from '../utils/env.config';
import { removeThisDeviceKeys, resetSharedEncryptionState, secureHistoryKeyForSignOut } from './chat-encryption';
import { userHandleFromCreationOptions } from './remembered-accounts';
import { signalPasskeyUserDetails, withPasskeyUserLabel } from './passkey-user-details';
import { currentPasskeyLabel } from './current-passkey-label';
import { isSessionRevokedError } from './session-ended';
import { announceSignOut } from './sign-out-sync';

interface CognitoConfig {
  userPoolId: string;
  clientId: string;
  identityPoolId?: string;
  region: string;
  endpoint?: string;
  cognitoDomain: string;
  cognitoRedirectSignIn: string;
  cognitoRedirectSignOut: string;
  graphqlEndpoint?: string;
}

interface CognitoTokens {
  idToken: string;
  accessToken: string;
  refreshToken?: string;
}

interface CognitoUser {
  username: string;
  email: string;
  sub: string;
}

/** The signed-in account's identifiers from the ID token (no token is returned). */
interface SignedInAccount {
  /** `cognito:username`: what InitiateAuth accepts as USERNAME. */
  username: string;
  sub: string;
  phoneNumber: string | null;
  /** `name`, `given_name` or `preferred_username`, whichever the token carries first. */
  name: string | null;
  /** `preferred_username`: the member's OneHook username, when the token carries it. */
  preferredUsername?: string | null;
}

const claim = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * The Cognito username `POST /identity/auth/social` returns for the linked account. `userId` (the
 * Cognito `sub`) is only a fallback for an older backend: Cognito does not accept it as a username.
 */
function socialSignInUsername(account: { userId?: string; signInUsername?: string } | null | undefined): string | null {
  return claim(account?.signInUsername) ?? claim(account?.userId);
}

class CognitoAuthService {
  /** Cognito user pool API endpoint, for the calls Amplify does not expose. */
  private readonly idpEndpoint: string;
  private readonly clientId: string;

  constructor(config: CognitoConfig) {
    this.idpEndpoint = config.endpoint || `https://cognito-idp.${config.region}.amazonaws.com/`;
    this.clientId = config.clientId;
    const loginWith: Record<string, unknown> = {
      phone: true,
      email: true,
    };
    if (
      config.cognitoDomain &&
      config.cognitoRedirectSignIn &&
      config.cognitoRedirectSignOut
    ) {
      loginWith.oauth = {
        responseType: 'code',
        scopes: ['phone', 'email', 'openid', 'profile', 'aws.cognito.signin.user.admin'],
        redirectSignIn: [config.cognitoRedirectSignIn],
        redirectSignOut: [config.cognitoRedirectSignOut],
        domain: config.cognitoDomain,
      };
    }

    // Built as a loose object because Amplify's Auth config is a discriminated
    // union that doesn't accept conditionally-spread Identity Pool/OAuth values cleanly.
    const cognito: Record<string, unknown> = {
      userPoolId: config.userPoolId,
      userPoolClientId: config.clientId,
      userPoolEndpoint: config.endpoint,
      loginWith,
    };

    // Identity Pool provides temporary AWS credentials for services like
    // Rekognition Face Liveness video streaming.
    if (config.identityPoolId) {
      cognito.identityPoolId = config.identityPoolId;
      cognito.allowGuestAccess = false;
    }

    Amplify.configure({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Auth: { Cognito: cognito as any },
      // Chat messaging is served by AppSync GraphQL (see OneHookBackend/packages/chat).
      // We authenticate to it with the Cognito user pool JWT (defaultAuthMode 'userPool').
      ...(config.graphqlEndpoint
        ? {
            API: {
              GraphQL: {
                endpoint: config.graphqlEndpoint,
                region: config.region,
                defaultAuthMode: 'userPool' as const,
              },
            },
          }
        : {}),
    });
  }

  private isEmail(identifier: string): boolean {
    return identifier.includes('@');
  }

  /**
   * Request a one-time code for a phone number OR email: two calls, per the auth-router protocol.
   *
   *   1. InitiateAuth (CUSTOM_AUTH) → CUSTOM_CHALLENGE `CHOOSE_DELIVERY`. A code is minted, nothing
   *      is sent yet (Cognito gives the trigger no ClientMetadata on InitiateAuth).
   *   2. Answer `{"send":"email"|"phone"}` with the same ClientMetadata → the code goes by that
   *      channel and the next challenge asks for it (PROVIDE_EMAIL_OTP / PROVIDE_PHONE_OTP). This
   *      answer is not counted as a wrong code.
   *
   * Resend is the same two calls again. Finish with {@link confirmLogin}.
   *
   * Phone: the send answer also carries `phoneNumber`, the E.164 number exactly as typed. Cognito
   * never gives the trigger the typed number for an unknown account, so without it the router can't
   * refuse a non-+91 number with SMS_COUNTRY_NOT_SUPPORTED (it just sends nothing).
   */
  async requestOtp(identifier: string): Promise<any> {
    const via: 'email' | 'phone' = this.isEmail(identifier) ? 'email' : 'phone';
    const clientMetadata = { authStrategy: via };
    const started = await signIn({
      username: identifier,
      options: {
        authFlowType: 'CUSTOM_WITHOUT_SRP',
        clientMetadata,
      },
    });
    if (started?.nextStep?.signInStep !== 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE') return started;
    // Already asking for the code: nothing to choose (only if the backend skipped CHOOSE_DELIVERY).
    const challenge = (started.nextStep as { additionalInfo?: Record<string, string> }).additionalInfo?.challenge;
    if (typeof challenge === 'string' && challenge.startsWith('PROVIDE_')) return started;
    const sendMetadata = via === 'phone' ? { ...clientMetadata, phoneNumber: identifier } : clientMetadata;
    return confirmSignIn({
      challengeResponse: JSON.stringify({ send: via }),
      options: { clientMetadata: sendMetadata },
    });
  }

  /**
   * Sign in with a password (only works if the user has set one). Uses Cognito's
   * USER_AUTH flow with the PASSWORD_SRP factor. May still return a follow-up
   * challenge (e.g. MFA), which the caller handles via {@link confirmLogin}.
   */
  async loginWithPassword(identifier: string, password: string): Promise<any> {
    return signIn({
      username: identifier,
      password,
      options: {
        authFlowType: 'USER_AUTH',
        preferredChallenge: 'PASSWORD_SRP',
      },
    });
  }

  /** @deprecated Use {@link requestOtp}. Kept for backward compatibility. */
  async login(phoneOrEmail: string): Promise<any> {
    return this.requestOtp(phoneOrEmail);
  }

  /**
   * Set (or reset) an account password using Cognito's code-based flow. Sends a
   * verification code to the account's email/phone. Works for passwordless
   * accounts setting a password for the first time — no old password required.
   */
  async requestPasswordReset(username: string): Promise<any> {
    return resetPassword({ username });
  }

  /** Confirm the code + new password to finish setting the account password. */
  async confirmPasswordSet(
    username: string,
    confirmationCode: string,
    newPassword: string
  ): Promise<void> {
    await confirmResetPassword({ username, confirmationCode, newPassword });
  }

  async confirmLogin(challengeResponse: string): Promise<any> {
    return confirmSignIn({ challengeResponse });
  }

  /**
   * Registers a passkey on the signed-in account (Amplify `associateWebAuthnCredential`). The
   * password manager saves it under the member's username and masked phone instead of Cognito's
   * opaque username (passkey-user-details.ts), and passkeys saved earlier are renamed to match.
   */
  /** Registers a passkey; resolves with its credential id (base64url) when the browser reports it. */
  async registerWebAuthn(): Promise<string | null> {
    return (await this.registerPasskey())?.credentialId ?? null;
  }

  /**
   * Registers a passkey and reports its credential id and whether its provider can store the history
   * key (`largeBlob.supported`). This browser remembers the passkey for the account (known-passkeys.ts).
   */
  async registerPasskey(): Promise<CreatedPasskey | null> {
    // The CURRENT username (Identity), not the token's, which still has the old one after a change.
    const account = await this.getSignedInAccount().catch(() => null);
    const label = await currentPasskeyLabel(account);
    let userHandle: string | null = null;
    takeCreatedPasskey();
    await withPasskeyCapture(() =>
      withPasskeyUserLabel(label, () => associateWebAuthnCredential(), {
        onUserHandle: (handle) => {
          userHandle = handle;
        },
      })
    );
    void signalPasskeyUserDetails(userHandle, label);
    const created = takeCreatedPasskey();
    if (created) rememberKnownPasskey(account?.sub, created.credentialId);
    return created;
  }

  /**
   * Every passkey registered on the signed-in account (Cognito ListWebAuthnCredentials), following
   * `nextToken` until the last page. Bounded so a server that keeps returning a token cannot spin.
   */
  async listPasskeys(): Promise<AuthWebAuthnCredential[]> {
    const all: AuthWebAuthnCredential[] = [];
    let nextToken: string | undefined;
    for (let page = 0; page < MAX_PASSKEY_PAGES; page += 1) {
      const result = await listWebAuthnCredentials({ pageSize: 20, ...(nextToken ? { nextToken } : {}) });
      all.push(...(result.credentials ?? []));
      nextToken = result.nextToken;
      if (!nextToken) break;
    }
    return all;
  }

  /** Removes one passkey from the account (Cognito DeleteWebAuthnCredential). */
  async deletePasskey(credentialId: string): Promise<void> {
    await deleteWebAuthnCredential({ credentialId });
  }

  /** Username, sub, phone and name of the signed-in account from the cached ID token, or null. */
  async getSignedInAccount(): Promise<SignedInAccount | null> {
    const session = await fetchAuthSession();
    const payload = session.tokens?.idToken?.payload;
    if (!payload) return null;
    const username = claim(payload['cognito:username']);
    const sub = claim(payload.sub);
    if (!username || !sub) return null;
    return {
      username,
      sub,
      phoneNumber: claim(payload.phone_number),
      name: claim(payload.name) ?? claim(payload.given_name) ?? claim(payload.preferred_username),
      preferredUsername: claim(payload.preferred_username),
    };
  }

  /**
   * The signed-in account's WebAuthn user handle: `user.id` (base64url) and `user.name` of Cognito
   * StartWebAuthnRegistration's creation options. Amplify does not expose that call on its own, so it
   * goes to the user pool API directly with the access token. It only starts a registration; nothing
   * is created, because CompleteWebAuthnRegistration is never called.
   */
  async getPasskeyUserHandle(): Promise<{ userHandle: string; userName: string | null } | null> {
    const session = await fetchAuthSession();
    const accessToken = session.tokens?.accessToken?.toString();
    if (!accessToken) return null;
    const response = await fetch(this.idpEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': 'AWSCognitoIdentityProviderService.StartWebAuthnRegistration',
      },
      body: JSON.stringify({ AccessToken: accessToken }),
    });
    if (!response.ok) throw new Error(`StartWebAuthnRegistration failed (${response.status})`);
    return userHandleFromCreationOptions(await response.json());
  }

  /**
   * The first factors Cognito offers this account, e.g. `['PASSWORD_SRP', 'PASSWORD', 'WEB_AUTHN']`
   * when it has a passkey. InitiateAuth USER_AUTH without PREFERRED_CHALLENGE only answers
   * SELECT_CHALLENGE with `AvailableChallenges`; nothing is sent to the member, and the returned
   * Session is discarded (the flow is never continued). Goes to the user pool API directly because
   * Amplify's signIn would keep that half-started flow as its active sign-in. Throws an Error named
   * after Cognito's error type (e.g. `UserNotFoundException`) when the call fails.
   */
  async getAvailableFirstFactors(username: string): Promise<string[]> {
    const response = await fetch(this.idpEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': 'AWSCognitoIdentityProviderService.InitiateAuth',
      },
      body: JSON.stringify({
        AuthFlow: 'USER_AUTH',
        ClientId: this.clientId,
        AuthParameters: { USERNAME: username },
      }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      __type?: string;
      message?: string;
      ChallengeName?: string;
      AvailableChallenges?: unknown;
    };
    if (!response.ok) {
      const name = (body.__type ?? '').split('#').pop() || 'InitiateAuthError';
      throw Object.assign(new Error(body.message || `InitiateAuth failed (${response.status})`), { name });
    }
    if (Array.isArray(body.AvailableChallenges)) {
      return body.AvailableChallenges.filter((c): c is string => typeof c === 'string');
    }
    return body.ChallengeName ? [body.ChallengeName] : [];
  }

  /**
   * Sign in using a Cognito-managed WebAuthn passkey via USER_AUTH (`WEB_AUTHN` challenge).
   */
  async loginWithPasskey(identifier: string): Promise<any> {
    // The same prompt also reads the key stored in the passkey, so history unlocks right after sign-in.
    const result = await withPasskeyCapture(() =>
      signIn({
        username: identifier,
        options: {
          authFlowType: 'USER_AUTH',
          preferredChallenge: 'WEB_AUTHN',
        },
      })
    );
    // This browser has now used that passkey for this account (Fix / Update may target it).
    const credentialId = peekSignInCredentialId();
    if (credentialId && result?.isSignedIn) {
      rememberKnownPasskey(await this.currentUserSub(), credentialId);
    }
    return result;
  }

  /**
   * Signs in with Google.
   *
   * The Cognito Hosted UI is intentionally not provisioned, so this does NOT use OAuth redirects:
   * it gets a Google ID token in-page (Google Identity Services), then {@link signInWithProviderToken}.
   */
  async signInWithGoogle(): Promise<void> {
    const idToken = await requestGoogleIdToken(googleClientId);
    return this.signInWithProviderToken('google', idToken);
  }

  /**
   * Signs in with Apple, in a popup on this page (Sign in with Apple JS), then
   * {@link signInWithProviderToken}. Not a Hosted UI redirect: no user-pool domain is provisioned.
   */
  async signInWithApple(): Promise<void> {
    const { idToken, authorizationCode } = await requestAppleIdToken(appleServicesId, appleRedirectUri);
    return this.signInWithProviderToken('apple', idToken, authorizationCode);
  }

  /**
   * The custom-auth sign-in for a Google/Apple identity token:
   *
   *   1. `POST /identity/auth/social` verifies the token server-side (signature, issuer, pinned
   *      audience) and returns the linked account's Cognito username (`signInUsername`);
   *   2. InitiateAuth CUSTOM_AUTH for that username;
   *   3. answer the FIRST challenge with `{"provider", "token"}` (no send step, so no code goes out).
   *      The trigger re-verifies the token and matches its `sub` against `custom:google_id` /
   *      `custom:apple_id` before Cognito issues any session.
   *
   * The account is never chosen by the client: the token's `sub` decides it on both hops.
   */
  private async signInWithProviderToken(
    provider: 'google' | 'apple',
    idToken: string,
    authorizationCode?: string
  ): Promise<void> {
    const label = provider === 'google' ? 'Google' : 'Apple';
    const account =
      provider === 'google'
        ? await IdentityApi.authSocial('GOOGLE', idToken)
        : await IdentityApi.authSocial('APPLE', idToken, authorizationCode);
    const username = socialSignInUsername(account);
    if (!username) {
      throw new Error(
        `No OneHook account is linked to this ${label} account. Sign in with your phone number, then link ${label} from your profile.`
      );
    }

    await signIn({ username, options: { authFlowType: 'CUSTOM_WITHOUT_SRP' } });
    const result = await confirmSignIn({ challengeResponse: JSON.stringify({ provider, token: idToken }) });
    // A token the trigger rejects comes back as another challenge, not an error.
    if (!result?.isSignedIn && result?.nextStep?.signInStep !== 'DONE') {
      throw new Error(`${label} sign-in failed. Please try again.`);
    }
  }

  /**
   * Signs in with a RegisterPhone sign-in ticket: the number already had an account, and its code was
   * just verified. CUSTOM_AUTH for `username`, then the FIRST challenge is answered with
   * `{"ticket":…}`; the trigger consumes the ticket (single use, 5 minutes, this account only), so no
   * second code is sent.
   */
  async signInWithTicket(username: string, ticket: string): Promise<void> {
    await signIn({ username, options: { authFlowType: 'CUSTOM_WITHOUT_SRP' } });
    const result = await confirmSignIn({ challengeResponse: JSON.stringify({ ticket }) });
    if (!result?.isSignedIn && result?.nextStep?.signInStep !== 'DONE') {
      throw new Error('Sign-in with your verified number was not accepted.');
    }
  }

  async getStoredTokens(): Promise<CognitoTokens | null> {
    try {
      const session = await fetchAuthSession();
      if (!session.tokens) return null;
      return {
        idToken: session.tokens.idToken?.toString() || '',
        accessToken: session.tokens.accessToken?.toString() || '',
      };
    } catch {
      return null;
    }
  }

  async getCurrentUser(): Promise<CognitoUser | null> {
    try {
      const session = await fetchAuthSession();
      if (!session.tokens) return null;
      const attributes = await fetchUserAttributes();
      return {
        username: session.tokens.idToken?.payload['cognito:username'] as string || '',
        email: attributes.email || '',
        sub: attributes.sub || '',
      };
    } catch (err) {
      console.error('getCurrentUser error:', err);
      return null;
    }
  }

  async refreshAccessToken(): Promise<CognitoTokens | null> {
    return this.getStoredTokens(); // fetchAuthSession handles refresh automatically in Amplify
  }

  /**
   * Signs out.
   *  - default: while the session is still valid, make sure this browser can re-open history next
   *    time, then drop the history private key (secureHistoryKeyForSignOut). Bounded and non-throwing.
   *  - `removeDeviceKeys`: "Also remove this device's message keys": removes this device from the
   *    account and deletes this account's keys here (removeThisDeviceKeys).
   *  - `keysAlreadyGone`: this device was removed and its keys are deleted; just sign out.
   *  - `global`: Cognito global sign-out, which signs every device out of the account.
   *  - `userId`: the account to clean up when the session can no longer say (Cognito revoked it and
   *    Amplify already dropped the tokens): the same key handling still runs for that account.
   * Every other tab of this browser follows (lib/sign-out-sync.ts).
   */
  async logout(
    options: { removeDeviceKeys?: boolean; keysAlreadyGone?: boolean; global?: boolean; userId?: string } = {}
  ): Promise<void> {
    if (!options.keysAlreadyGone) {
      const userId = (await this.currentUserSub()) ?? options.userId ?? null;
      if (userId) {
        if (options.removeDeviceKeys) await removeThisDeviceKeys(userId).catch(() => undefined);
        else await secureHistoryKeyForSignOut(userId);
      }
    }
    resetSharedEncryptionState();
    try {
      await signOut(options.global ? { global: true } : undefined);
    } finally {
      // Every other tab of this browser signs out too (lib/sign-out-sync.ts).
      announceSignOut();
    }
  }

  /**
   * Asks Cognito whether this session still exists (GetUser through `fetchUserAttributes`, which
   * refreshes the tokens first if they expired). GetUser rejects a revoked access token, and the
   * refresh rejects a revoked refresh token, both with `NotAuthorizedException`, as for a disabled
   * user. Resolves `'revoked'` only then; `'unknown'` for anything else (offline, timeout, 5xx, not
   * signed in), which must never sign anyone out.
   *
   * GetUser also answers `NotAuthorizedException` ("Access Token has expired") for a token that this
   * browser still thinks is valid because its clock moved back after sign-in (Amplify judges expiry by
   * the local clock plus the drift it measured then). So a refused access token is not the end: the
   * tokens are refreshed once (the refresh does not depend on the local clock, and re-measures the
   * drift) and GetUser asked again. Only a refused refresh, or a refusal of the fresh token, is
   * `'revoked'`.
   */
  async checkSession(): Promise<'valid' | 'revoked' | 'unknown'> {
    try {
      await fetchUserAttributes();
      return 'valid';
    } catch (err) {
      if (!isSessionRevokedError(err)) return 'unknown';
    }
    try {
      const session = await fetchAuthSession({ forceRefresh: true });
      // Amplify answers a refused refresh (NotAuthorizedException) with no tokens.
      if (!session.tokens) return 'revoked';
      await fetchUserAttributes();
      return 'valid';
    } catch (err) {
      return isSessionRevokedError(err) ? 'revoked' : 'unknown';
    }
  }

  /**
   * Whether this browser has a session, for the start-up check. Tokens on file count unless Cognito
   * definitively refuses them ({@link checkSession}): a failed network call, or a local clock that
   * makes a valid token look expired, keeps the member signed in.
   */
  async hasSession(): Promise<boolean> {
    try {
      const session = await fetchAuthSession();
      if (!session.tokens) return false;
    } catch {
      return false;
    }
    return (await this.checkSession()) !== 'revoked';
  }

  /** The signed-in user's `sub` from the cached session, or null. No network call when tokens are valid. */
  private async currentUserSub(): Promise<string | null> {
    try {
      const session = await fetchAuthSession();
      const sub = session.tokens?.idToken?.payload?.sub ?? session.tokens?.accessToken?.payload?.sub;
      return typeof sub === 'string' && sub ? sub : null;
    } catch {
      return null;
    }
  }
}

/** Cognito allows 20 passkeys per user; 10 pages of 20 is far beyond any real account. */
const MAX_PASSKEY_PAGES = 10;

let cognitoAuthService: CognitoAuthService | null = null;

export function initializeCognitoAuth(config: CognitoConfig): CognitoAuthService {
  cognitoAuthService = new CognitoAuthService(config);
  return cognitoAuthService;
}

export function getCognitoAuth(): CognitoAuthService {
  if (!cognitoAuthService) {
    throw new Error('Cognito auth service not initialized');
  }
  return cognitoAuthService;
}

export type { CognitoTokens, CognitoUser, SignedInAccount };