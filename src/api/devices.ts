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
 * All four go through the SDK: Remove (one device) and Sign out of all other devices in api/chat.ts and
 * api/sessions.ts, these two here.
 */
import { callSdk, sdkClient } from './sdk-client';

/** 409 code of Sign out for this browser's own sign-in. */
export const OWN_DEVICE = 'OWN_DEVICE';
/** 409 code of Remove all other devices: they are the only places the message history is kept. */
export const ONLY_HISTORY_HOLDERS = 'ONLY_HISTORY_HOLDERS';

export interface RemoveOthersResult {
  removed: number;
  deviceIds: string[];
}

const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

export const DevicesApi = {
  /** Signs out one of the member's other devices. Throws {@link ApiError} (404, 409 `OWN_DEVICE`). */
  signOutDevice: async (deviceId: string): Promise<void> => {
    await callSdk(() => sdkClient.signOutDevice({ deviceId }));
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
    const out = await callSdk(() =>
      sdkClient.removeOtherDevices({
        deviceId: input.deviceId,
        holdsHistoryKey: input.holdsHistoryKey,
        ...(input.acknowledgeHistoryLoss ? { acknowledgeHistoryLoss: true } : {}),
      })
    );
    // The SDK types both as required; still treat a missing count or list as empty.
    const deviceIds = Array.isArray(out.deviceIds) ? out.deviceIds.filter((d): d is string => typeof d === 'string') : [];
    return { removed: count(out.removed) || deviceIds.length, deviceIds };
  },
};
