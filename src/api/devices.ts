/**
 * Device actions of the signed-in member on the Chat service (OneHookBackend docs/history-restore-plan.md
 * §5.13, "The four device actions"):
 *
 *  - `POST /chat/devices/{deviceId}/sign-out` (SignOutDevice): ends only that device's sign-in. It stays
 *    registered and keeps its keys. 404 when it is not one of the member's devices; 409 `OWN_DEVICE` for
 *    this browser's own sign-in (use the normal sign-out).
 *  - `POST /chat/devices/remove-others` (RemoveOtherDevices) with `{deviceId, holdsHistoryKey,
 *    acknowledgeHistoryLoss}`: removes every other device. 409 `ONLY_HISTORY_HOLDERS` when they are the only
 *    places the message history is kept; retry with `acknowledgeHistoryLoss: true` to remove them anyway.
 *
 * Remove (one device) and Sign out of all other devices go through the SDK (api/chat.ts, api/sessions.ts).
 *
 * TEMPORARY: the installed `onehook-api-client` (2.36.0) has no operations for these two routes yet, so
 * these are hand-built requests to the API, authenticated exactly like the SDK (sdk-client.ts
 * `authorizationHeaders`) and listed as TEMPORARY route exceptions in src/tests/api-route-contract.test.ts.
 * That test fails as soon as the installed SDK has the operations: then call them through `sdkClient` and
 * drop the exceptions.
 */
import { apiBaseUrl } from '../utils/env.config';
import { ApiError } from '../lib/api-client';
import { bodyCode, errorMessage } from '../lib/api-errors';
import { isSignedOutRefusal, reportChatSignedOut } from '../lib/chat-refusals';
import { authorizationHeaders } from './sdk-client';

/** 409 code of Sign out for this browser's own sign-in. */
export const OWN_DEVICE = 'OWN_DEVICE';
/** 409 code of Remove all other devices: they are the only places the message history is kept. */
export const ONLY_HISTORY_HOLDERS = 'ONLY_HISTORY_HOLDERS';

export interface RemoveOthersResult {
  removed: number;
  deviceIds: string[];
}

/** Reads a hand-built Chat answer; a failure throws {@link ApiError} and a SIGNED_OUT refusal is reported. */
async function read(response: Promise<Response>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await response;
  } catch (err) {
    throw new ApiError(errorMessage(err, 'Network request failed'), 0, 'NETWORK_ERROR', err);
  }
  const parsed: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new ApiError(errorMessage(parsed, `Request failed with status ${res.status}`), res.status, bodyCode(parsed), parsed);
    // Like every SDK call to Chat (sdk-client.ts): this sign-in was signed out from another device.
    if (isSignedOutRefusal(error)) reportChatSignedOut(error);
    throw error;
  }
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

export const DevicesApi = {
  /** Signs out one of the member's other devices. Throws {@link ApiError} (404, 409 `OWN_DEVICE`). */
  signOutDevice: async (deviceId: string): Promise<void> => {
    const headers = await authorizationHeaders();
    await read(fetch(`${apiBaseUrl}/chat/devices/${encodeURIComponent(deviceId)}/sign-out`, { method: 'POST', headers }));
  },

  /**
   * Removes every device but this one. Throws {@link ApiError}; 409 {@link ONLY_HISTORY_HOLDERS} unless
   * `acknowledgeHistoryLoss`.
   */
  removeOtherDevices: async (input: {
    deviceId: string;
    holdsHistoryKey: boolean;
    acknowledgeHistoryLoss?: boolean;
  }): Promise<RemoveOthersResult> => {
    const headers = { 'Content-Type': 'application/json', ...(await authorizationHeaders()) };
    const out = await read(
      fetch(`${apiBaseUrl}/chat/devices/remove-others`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId: input.deviceId,
          holdsHistoryKey: input.holdsHistoryKey,
          ...(input.acknowledgeHistoryLoss ? { acknowledgeHistoryLoss: true } : {}),
        }),
      })
    );
    const deviceIds = Array.isArray(out.deviceIds) ? out.deviceIds.filter((d): d is string => typeof d === 'string') : [];
    return { removed: count(out.removed) || deviceIds.length, deviceIds };
  },
};
