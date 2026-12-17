/**
 * Sessions of the signed-in member on the Chat service.
 *
 * `POST /chat/sessions/sign-out-others` (SignOutOtherSessions) ends every session of the account
 * except this one (the backend revokes the other devices' refresh tokens; this browser stays signed
 * in) and answers `{"revoked": n, "signedOutDevices": m}`: m other registered devices were told to sign
 * out (`SIGNED_OUT`; they keep their keys). 409 `SESSION_TRACKING_OFF` while the backend can't tell this
 * session apart. The installed SDK (2.36.0) does not type `signedOutDevices` yet, so it is read from the
 * output as it arrives.
 */
import { callSdk, sdkClient } from './sdk-client';

export interface SignOutOthersResult {
  /** How many other sessions were ended (0: none was signed in). */
  revoked: number;
  /** How many other devices were signed out: `signedOutDevices` when the backend says, else `revoked`. */
  devices: number;
}

/** 409 code: the backend does not track sessions yet, so it can't sign the others out. */
export const SESSION_TRACKING_OFF = 'SESSION_TRACKING_OFF';

export const SessionsApi = {
  /** Signs out every other device of the account. Throws {@link ApiError} (status and `code`). */
  signOutOthers: async (): Promise<SignOutOthersResult> => {
    const out = await callSdk(() => sdkClient.signOutOtherSessions({}));
    // The SDK types `revoked` as an int; still treat a missing or negative count as 0.
    const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    const revoked = count(out.revoked);
    const signedOutDevices = (out as { signedOutDevices?: unknown }).signedOutDevices;
    return { revoked, devices: typeof signedOutDevices === 'number' ? count(signedOutDevices) : revoked };
  },
};
