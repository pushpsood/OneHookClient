/**
 * A live `DEVICE_REMOVED` notification: one of the member's devices was removed (from Settings on
 * another device). The backend has already ended that device's session.
 *
 *  - It names THIS browser's chat device: the same path as a registration answering DEVICE_REVOKED
 *    (chat-encryption.ts `handleThisDeviceRemoved`): this browser's keys are deleted, and the app shell
 *    (AppContent's `onDeviceRevoked` listener) signs out once under the session-ended lock and says why;
 *  - another device (or no device id, from an older backend): the device list, if open, is re-read.
 */
import { handleThisDeviceRemoved, thisBrowserDeviceId } from './chat-encryption';
import { notifyAccountChanged } from './account-events';
import { requestSessionEnd } from './session-ended';

export type DeviceRemovedOutcome = 'this-device' | 'other-device';

export async function applyDeviceRemoved(userId: string, deviceId: unknown): Promise<DeviceRemovedOutcome> {
  const removed = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (removed && userId) {
    const mine = await thisBrowserDeviceId(userId);
    if (mine && mine === removed) {
      await handleThisDeviceRemoved(userId);
      return 'this-device';
    }
  }
  notifyAccountChanged('devices');
  return 'other-device';
}

/**
 * A live `SIGNED_OUT` notification: one of the member's devices was signed out from another device (Sign
 * out, Sign out of all other devices). The backend has already ended that device's session.
 *
 *  - It names THIS browser's chat device: the app signs out (requestSessionEnd 'signed-out', the same full
 *    sign-out as the member's own, which keeps the device key) and the sign-in screen says why;
 *  - another device (or no device id): the device list, if open, is re-read.
 */
export async function applyDeviceSignedOut(userId: string, deviceId: unknown): Promise<DeviceRemovedOutcome> {
  const signedOut = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (signedOut && userId) {
    const mine = await thisBrowserDeviceId(userId);
    if (mine && mine === signedOut) {
      requestSessionEnd('signed-out');
      return 'this-device';
    }
  }
  notifyAccountChanged('devices');
  return 'other-device';
}
