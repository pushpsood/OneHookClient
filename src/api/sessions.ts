/**
 * Sessions of the signed-in member on the Chat service.
 *
 * `POST /chat/sessions/sign-out-others` (SignOutOtherSessions) ends every session of the account
 * except this one (the backend revokes the other devices' refresh tokens; this browser stays signed
 * in) and answers `{"revoked": n}`. 409 `SESSION_TRACKING_OFF` while the backend can't tell this
 * session apart.
 */
import { callSdk, sdkClient } from './sdk-client';

export interface SignOutOthersResult {
  /** How many other sessions were ended (0: none was signed in). */
  revoked: number;
}

/** 409 code: the backend does not track sessions yet, so it can't sign the others out. */
export const SESSION_TRACKING_OFF = 'SESSION_TRACKING_OFF';

export const SessionsApi = {
  /** Signs out every other device of the account. Throws {@link ApiError} (status and `code`). */
  signOutOthers: async (): Promise<SignOutOthersResult> => {
    const out = await callSdk(() => sdkClient.signOutOtherSessions({}));
    // The SDK types `revoked` as an int; still treat a missing or negative count as 0.
    const revoked = out.revoked;
    return { revoked: Number.isFinite(revoked) && revoked > 0 ? Math.floor(revoked) : 0 };
  },
};
