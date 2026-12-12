/**
 * Sessions of the signed-in member on the Chat service.
 *
 * `POST /chat/sessions/sign-out-others` ends every session of the account except this one (the
 * backend revokes the other devices' refresh tokens; this browser stays signed in) and answers
 * `{"revoked": n}`. 409 `SESSION_TRACKING_OFF` while the backend can't tell this session apart.
 *
 * The installed `onehook-api-client` has no operation for it yet, so this is the one hand-built
 * request to the API, authenticated exactly like the SDK (sdk-client.ts `authorizationHeaders`) and
 * listed as a route exception in src/tests/api-route-contract.test.ts. Once the SDK publishes the
 * operation, call it through `sdkClient` and drop the exception.
 */
import { apiBaseUrl } from '../utils/env.config';
import { ApiError } from '../lib/api-client';
import { bodyCode, errorMessage } from '../lib/api-errors';
import { authorizationHeaders } from './sdk-client';

export interface SignOutOthersResult {
  /** How many other sessions were ended (0: none was signed in). */
  revoked: number;
}

/** 409 code: the backend does not track sessions yet, so it can't sign the others out. */
export const SESSION_TRACKING_OFF = 'SESSION_TRACKING_OFF';

export const SessionsApi = {
  /** Signs out every other device of the account. Throws {@link ApiError} (status and `code`). */
  signOutOthers: async (): Promise<SignOutOthersResult> => {
    const headers = { 'Content-Type': 'application/json', ...(await authorizationHeaders()) };
    let response: Response;
    try {
      response = await fetch(`${apiBaseUrl}/chat/sessions/sign-out-others`, {
        method: 'POST',
        headers,
        body: '{}',
      });
    } catch (err) {
      throw new ApiError(errorMessage(err, 'Network request failed'), 0, 'NETWORK_ERROR', err);
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(
        errorMessage(body, `Request failed with status ${response.status}`),
        response.status,
        bodyCode(body),
        body
      );
    }
    // Read defensively: a number, or a numeric string from a looser serializer.
    const raw = (body as { revoked?: unknown } | null)?.revoked;
    const revoked = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    return { revoked: Number.isFinite(revoked) && revoked > 0 ? Math.floor(revoked) : 0 };
  },
};
