import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A removed device that missed the DEVICE_REMOVED push is signed out once by its failed token refresh
 * (keys kept). When the member signs in again, RegisterDevice answers 403 DEVICE_REVOKED with
 * `signOut: false` (OneHookBackend chat.smithy `DeviceRevokedError`): the browser deletes its keys for
 * the account, registers a new device id and stays signed in, so it is not signed out a second time.
 * `signOut` true or absent keeps the sign-out. DEVICE_REVOKED from any other Chat REST route is handled
 * like the refused registration (lib/chat-encryption.ts `handleChatDeviceRevoked`).
 */

const api = vi.hoisted(() => ({
  registerDevice: vi.fn(),
  getSelfDevices: vi.fn(),
  getHistoryState: vi.fn(),
  putHistoryWrap: vi.fn(),
  establishHistoryEpoch: vi.fn(),
  revokeHistoryWrap: vi.fn(),
  revokeDevice: vi.fn(),
}));
vi.mock('../api/chat', () => ({ ChatApi: api }));

import {
  ChatEncryptionManager,
  handleChatDeviceRevoked,
  onDeviceRevoked,
  resetSharedEncryptionState,
  thisBrowserDeviceId,
} from '../lib/chat-encryption';
import { deviceRevokedSignsOut, isDeviceRevoked } from '../lib/chat-refusals';
import { ApiError } from '../lib/api-client';

/** RegisterDevice's 403 as callSdk rethrows it: ApiError with the SDK exception (body fields) as details. */
const revoked = (signOut?: boolean) =>
  new ApiError('This device was removed from the account', 403, 'DEVICE_REVOKED', {
    code: 'DEVICE_REVOKED',
    error: 'This device was removed from the account',
    ...(signOut === undefined ? {} : { signOut }),
    $metadata: { httpStatusCode: 403 },
  });

let stopListening: () => void = () => undefined;
const signOutRequested = vi.fn();

beforeEach(() => {
  resetSharedEncryptionState();
  vi.clearAllMocks();
  api.registerDevice.mockResolvedValue({});
  api.getSelfDevices.mockResolvedValue({ devices: [] });
  api.putHistoryWrap.mockResolvedValue({});
  api.getHistoryState.mockResolvedValue({ epochs: [], activeEpoch: 0, wraps: [] });
  api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
  stopListening = onDeviceRevoked(signOutRequested);
});

afterEach(() => stopListening());

async function signedInDevice(userId: string): Promise<string> {
  await new ChatEncryptionManager(userId).initialize();
  const deviceId = await thisBrowserDeviceId(userId);
  expect(deviceId).toBeTruthy();
  // The member signs out (keys kept) and back in.
  resetSharedEncryptionState();
  api.registerDevice.mockClear();
  return deviceId!;
}

describe('reading DEVICE_REVOKED', () => {
  it('signOut is true unless the answer says false', () => {
    expect(isDeviceRevoked(revoked())).toBe(true);
    expect(deviceRevokedSignsOut(revoked())).toBe(true);
    expect(deviceRevokedSignsOut(revoked(true))).toBe(true);
    expect(deviceRevokedSignsOut(revoked(false))).toBe(false);
    // A raw SDK exception (body copied onto it).
    expect(deviceRevokedSignsOut(Object.assign(new Error('UnknownError'), { code: 'DEVICE_REVOKED', signOut: false }))).toBe(false);
    expect(isDeviceRevoked(new ApiError('Forbidden', 403, 'FORBIDDEN'))).toBe(false);
  });
});

describe('RegisterDevice answers DEVICE_REVOKED', () => {
  it('signOut: false: new keys and a new device id, registered again, no sign-out', async () => {
    const oldDeviceId = await signedInDevice('user-again');
    api.registerDevice.mockRejectedValueOnce(revoked(false)).mockResolvedValue({});

    await new ChatEncryptionManager('user-again').initialize();

    expect(api.registerDevice).toHaveBeenCalledTimes(2);
    const [first, second] = api.registerDevice.mock.calls.map(([req]) => req);
    expect(first.deviceId).toBe(oldDeviceId);
    expect(second.deviceId).not.toBe(oldDeviceId);
    expect(second.publicKey).not.toBe(first.publicKey);
    expect(await thisBrowserDeviceId('user-again')).toBe(second.deviceId);
    expect(signOutRequested).not.toHaveBeenCalled();
  });

  it('signOut: false twice: the second refusal signs out (once only)', async () => {
    await signedInDevice('user-twice');
    api.registerDevice.mockRejectedValue(revoked(false));
    await expect(new ChatEncryptionManager('user-twice').initialize()).rejects.toThrow(/removed from your account/);
    expect(api.registerDevice).toHaveBeenCalledTimes(2);
    expect(signOutRequested).toHaveBeenCalledTimes(1);
    expect(await thisBrowserDeviceId('user-twice')).toBeNull();
  });

  it.each([
    ['true', true],
    ['absent', undefined],
  ])('signOut %s: keys deleted and signed out, as before', async (_label, signOut) => {
    const userId = `user-out-${String(signOut)}`;
    await signedInDevice(userId);
    api.registerDevice.mockRejectedValue(revoked(signOut));
    await expect(new ChatEncryptionManager(userId).initialize()).rejects.toThrow(/removed from your account/);
    expect(api.registerDevice).toHaveBeenCalledTimes(1);
    expect(signOutRequested).toHaveBeenCalledWith(userId);
    expect(await thisBrowserDeviceId(userId)).toBeNull();
  });

  it('several managers noticing signOut: false make one new device', async () => {
    const oldDeviceId = await signedInDevice('user-many');
    api.registerDevice.mockImplementation(async (req: { deviceId: string }) => {
      if (req.deviceId === oldDeviceId) throw revoked(false);
      return {};
    });
    await Promise.all([
      new ChatEncryptionManager('user-many').initialize(),
      new ChatEncryptionManager('user-many').initialize(),
    ]);
    const ids = new Set(api.registerDevice.mock.calls.map(([req]) => req.deviceId).filter((id) => id !== oldDeviceId));
    expect(ids.size).toBe(1);
    expect(await thisBrowserDeviceId('user-many')).toBe([...ids][0]);
    expect(signOutRequested).not.toHaveBeenCalled();
  });
});

describe('DEVICE_REVOKED from another Chat route', () => {
  it('without signOut: handled like a refused registration (keys deleted, sign-out once)', async () => {
    await signedInDevice('user-route');
    await handleChatDeviceRevoked('user-route', new ApiError('Forbidden', 403, 'DEVICE_REVOKED', { code: 'DEVICE_REVOKED' }));
    await handleChatDeviceRevoked('user-route', new ApiError('Forbidden', 403, 'DEVICE_REVOKED', { code: 'DEVICE_REVOKED' }));
    expect(signOutRequested).toHaveBeenCalledTimes(1);
    expect(await thisBrowserDeviceId('user-route')).toBeNull();
  });

  it('with signOut: false: keys deleted, no sign-out, the next registration is a new device', async () => {
    const oldDeviceId = await signedInDevice('user-route-again');
    await handleChatDeviceRevoked('user-route-again', revoked(false));
    expect(signOutRequested).not.toHaveBeenCalled();
    expect(await thisBrowserDeviceId('user-route-again')).toBeNull();
    await new ChatEncryptionManager('user-route-again').initialize();
    expect(api.registerDevice.mock.calls.at(-1)![0].deviceId).not.toBe(oldDeviceId);
  });
});
