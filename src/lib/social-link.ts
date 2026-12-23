import { IdentityApi } from '../api/identity';
import { requestGoogleAuthorizationCode, requestGoogleIdToken } from './google-identity';
import { requestAppleIdToken } from './apple-identity';
import { appleRedirectUri, appleServicesId, googleClientId, googleLinkUsesCodeFlow } from '../utils/env.config';

/**
 * Links Google to the signed-in member (`POST /identity/user/social/link`). Used by account settings and
 * by onboarding. Rejects with "Google sign-in was cancelled." when the member closes Google's window (see
 * `isProviderCancel`).
 *
 * With the stage's own web client (localhost on gamma; onehook.club on prod) this sends Google's
 * authorization code, so the backend keeps a revocable grant and unlinking or deleting the account also
 * ends the member's Google access. The onehook.club site still runs on gamma with the old project's
 * client until prod launches; that client's secret is not held, so it links with the ID token alone.
 */
export async function linkGoogleAccount(): Promise<void> {
  if (googleLinkUsesCodeFlow) {
    const code = await requestGoogleAuthorizationCode(googleClientId);
    await IdentityApi.linkGoogleWithAuthorizationCode(code);
    return;
  }
  const token = await requestGoogleIdToken(googleClientId);
  await IdentityApi.linkSocial('GOOGLE', token);
}

/** Use the authenticated link endpoint so a popup can never switch the active member. */
export async function linkAppleAccount(): Promise<void> {
  const { idToken, authorizationCode } = await requestAppleIdToken(appleServicesId, appleRedirectUri);
  await IdentityApi.linkSocial('APPLE', idToken, authorizationCode);
}
