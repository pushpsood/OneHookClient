import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The building blocks behind account settings:
 *  - `resetHistoryKey` ("Start over with new encryption keys"): epoch N+1, a fresh key, horizonAt = now,
 *    a DEVICE wrap in the same call, then a passkey wrap where possible; a lost race changes nothing.
 *  - `revokePasskeyUnlock`: removing a passkey also removes its PRF wrap
 *    (DELETE /chat/history/wraps/{epoch}/PRF/{wrapId}).
 *  - `listPasskeys`: follows Cognito's nextToken to the last page.
 *  - The pure helpers that keep settings honest across a background refetch.
 */

const api = vi.hoisted(() => ({
  registerDevice: vi.fn(),
  getSelfDevices: vi.fn(),
  getHistoryState: vi.fn(),
  putHistoryWrap: vi.fn(),
  establishHistoryEpoch: vi.fn(),
  revokeHistoryWrap: vi.fn(),
}));
vi.mock('../api/chat', () => ({ ChatApi: api }));

const prf = vi.hoisted(() => ({ isPrfSupported: vi.fn(), derivePasskeySecretWithId: vi.fn() }));
vi.mock('../lib/passkey-prf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/passkey-prf')>()),
  isPrfSupported: prf.isPrfSupported,
  derivePasskeySecretWithId: prf.derivePasskeySecretWithId,
}));

const amplifyAuth = vi.hoisted(() => ({ listWebAuthnCredentials: vi.fn(), deleteWebAuthnCredential: vi.fn() }));
vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({
  associateWebAuthnCredential: vi.fn(),
  confirmResetPassword: vi.fn(),
  confirmSignIn: vi.fn(),
  confirmUserAttribute: vi.fn(),
  fetchAuthSession: vi.fn(),
  fetchUserAttributes: vi.fn(),
  resetPassword: vi.fn(),
  signIn: vi.fn(),
  signInWithRedirect: vi.fn(),
  signOut: vi.fn(),
  updateUserAttribute: vi.fn(),
  listWebAuthnCredentials: amplifyAuth.listWebAuthnCredentials,
  deleteWebAuthnCredential: amplifyAuth.deleteWebAuthnCredential,
}));

import { ChatEncryptionManager, normalizeCredentialId, resetSharedEncryptionState } from '../lib/chat-encryption';
import { initializeCognitoAuth } from '../lib/cognito-auth';
import { reconcileSocial } from '../lib/account-connections';
import { backsRecovery, describePasskeyAddError, reconcilePasskeys, PASSKEY_COPY } from '../lib/passkey-management';

const USER = 'user-reset';

function readRecord(userId: string): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('onehook-e2ee', 3);
    open.onupgradeneeded = () => open.result.createObjectStore('identity-keys', { keyPath: 'userId' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction('identity-keys', 'readonly').objectStore('identity-keys').get(userId);
      get.onsuccess = () => resolve(get.result as Record<string, unknown> | undefined);
      get.onerror = () => reject(get.error);
    };
  });
}

const EPOCH_3 = {
  epochs: [
    { epoch: 1, keyId: 'hk-1', publicKey: 'p1', createdAt: 1 },
    { epoch: 3, keyId: 'hk-3', publicKey: 'p3', createdAt: 3 },
  ],
  activeEpoch: 3,
  wraps: [{ epoch: 3, method: 'PRF', wrapId: 'cred_A-1', wrappedKey: 'sealed', createdAt: 3 }],
};

beforeEach(() => {
  resetSharedEncryptionState();
  vi.clearAllMocks();
  api.registerDevice.mockResolvedValue({});
  api.getSelfDevices.mockResolvedValue({ devices: [] });
  api.putHistoryWrap.mockResolvedValue({});
  api.revokeHistoryWrap.mockResolvedValue(undefined);
  prf.isPrfSupported.mockResolvedValue(false);
});

describe('resetHistoryKey', () => {
  it('establishes epoch N+1 with horizonAt = now and a DEVICE wrap, and holds the new key', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
    const before = Date.now();

    const manager = new ChatEncryptionManager(USER);
    expect(await manager.resetHistoryKey()).toBe(true);

    expect(api.registerDevice).toHaveBeenCalledTimes(1);
    expect(api.establishHistoryEpoch).toHaveBeenCalledTimes(1);
    const request = api.establishHistoryEpoch.mock.calls[0][0];
    const stored = (await readRecord(USER))!;
    expect(request).toMatchObject({ epoch: 4, expectedEpoch: 3 });
    expect(request.horizonAt).toBeGreaterThanOrEqual(before);
    expect(request.horizonAt).toBeLessThanOrEqual(Date.now());
    expect(request.wraps).toEqual([
      { method: 'DEVICE', wrapId: stored.deviceId, wrappedKey: expect.any(String) },
    ]);
    expect(stored.historyEpoch).toBe(4);
    expect(stored.historyKeyId).toBe(request.keyId);
    expect(stored.historyPrivateKeyPkcs8).toBeInstanceOf(Uint8Array);
    expect(await manager.holdsHistoryKey()).toBe(true);
  });

  it('adds a passkey wrap on the new epoch where PRF is available', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
    prf.isPrfSupported.mockResolvedValue(true);
    prf.derivePasskeySecretWithId.mockResolvedValue({ credentialId: 'cred-new', secret: new Uint8Array(32).fill(7) });

    await new ChatEncryptionManager(USER).resetHistoryKey();
    expect(api.putHistoryWrap).toHaveBeenCalledWith(
      expect.objectContaining({ epoch: 4, method: 'PRF', wrapId: expect.stringMatching(/^cred-new~[A-Za-z0-9_-]{8}$/), wrappedKey: expect.any(String) })
    );
  });

  it('sends no horizon when the account has no epoch yet', async () => {
    api.getHistoryState.mockResolvedValue({ epochs: [] });
    api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
    await new ChatEncryptionManager(USER).resetHistoryKey();
    expect(api.establishHistoryEpoch.mock.calls[0][0]).toMatchObject({ epoch: 1, expectedEpoch: 0, horizonAt: undefined });
  });

  it('returns false and keeps no key when another device won the race (409)', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    api.establishHistoryEpoch.mockRejectedValue(Object.assign(new Error('Conflict'), { status: 409 }));

    const fresh = 'user-race'; // a browser that held no history key before
    const manager = new ChatEncryptionManager(fresh);
    expect(await manager.resetHistoryKey()).toBe(false);
    expect((await readRecord(fresh))!.historyEpoch).toBeUndefined();
    expect(await manager.holdsHistoryKey()).toBe(false);
  });

  it('propagates other failures', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    api.establishHistoryEpoch.mockRejectedValue(Object.assign(new Error('Server error'), { status: 500 }));
    await expect(new ChatEncryptionManager(USER).resetHistoryKey()).rejects.toThrow('Server error');
  });
});

describe('revokePasskeyUnlock', () => {
  it('deletes the PRF wrap whose wrapId is the passkey, on the active epoch', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    // Cognito may spell the id in standard base64; the wrap uses base64url.
    expect(await new ChatEncryptionManager(USER).revokePasskeyUnlock('cred/A+1==')).toBe(true);
    expect(api.revokeHistoryWrap).toHaveBeenCalledWith(3, 'PRF', 'cred_A-1');
  });

  it('treats an already-deleted wrap (404) as done', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    api.revokeHistoryWrap.mockRejectedValue(Object.assign(new Error('No such wrap'), { status: 404 }));
    expect(await new ChatEncryptionManager(USER).revokePasskeyUnlock('cred_A-1')).toBe(true);
  });

  it('does nothing for a passkey that backs no wrap', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    expect(await new ChatEncryptionManager(USER).revokePasskeyUnlock('other')).toBe(false);
    expect(api.revokeHistoryWrap).not.toHaveBeenCalled();
  });

  it('reports the PRF wrap ids so settings can mark the recovery passkey', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    const methods = await new ChatEncryptionManager(USER).historyUnlockMethods();
    expect(methods.prfWrapIds).toEqual(['cred_A-1']);
    expect(backsRecovery('cred/A+1', methods.prfWrapIds)).toBe(true);
    expect(normalizeCredentialId('ab+/c==')).toBe('ab-_c');
  });
});

describe('listPasskeys', () => {
  it('follows nextToken across pages', async () => {
    const auth = initializeCognitoAuth({
      userPoolId: 'pool',
      clientId: 'client',
      region: 'us-east-1',
      cognitoDomain: '',
      cognitoRedirectSignIn: '',
      cognitoRedirectSignOut: '',
    });
    amplifyAuth.listWebAuthnCredentials
      .mockResolvedValueOnce({ credentials: [{ credentialId: 'a' }], nextToken: 't1' })
      .mockResolvedValueOnce({ credentials: [{ credentialId: 'b' }], nextToken: 't2' })
      .mockResolvedValueOnce({ credentials: [{ credentialId: 'c' }] });

    const all = await auth.listPasskeys();
    expect(all.map((c) => c.credentialId)).toEqual(['a', 'b', 'c']);
    expect(amplifyAuth.listWebAuthnCredentials.mock.calls.map(([input]) => input.nextToken)).toEqual([undefined, 't1', 't2']);

    await auth.deletePasskey('a');
    expect(amplifyAuth.deleteWebAuthnCredential).toHaveBeenCalledWith({ credentialId: 'a' });
  });
});

describe('refetch reconciliation', () => {
  it('a stale read cannot undo a confirmed link or unlink; an agreeing read clears the expectation', () => {
    const linked = { googleId: 'linked' };
    const stale = reconcileSocial(linked, {}, { google: true });
    expect(stale.state.googleId).toBe('linked');
    expect(stale.expected).toEqual({ google: true });

    const agreeing = reconcileSocial(linked, { googleId: 'g-1', googleEmail: 'a@gmail.com' }, { google: true });
    expect(agreeing.state).toMatchObject({ googleId: 'g-1', googleEmail: 'a@gmail.com' });
    expect(agreeing.expected).toEqual({});

    const unlinked = reconcileSocial({}, { googleId: 'g-1' }, { google: false });
    expect(unlinked.state.googleId).toBeUndefined();
  });

  it('keeps a just-added passkey until the server returns a new one', () => {
    const pending = { id: 'pending-1', name: 'New passkey', pending: true };
    const known = new Set(['a']);
    expect(reconcilePasskeys([{ id: 'a', name: 'A' }, pending], [{ id: 'a', name: 'A' }], known)).toHaveLength(2);
    expect(
      reconcilePasskeys([{ id: 'a', name: 'A' }, pending], [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], known)
    ).toEqual([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  });

  it('maps registration failures to the member-facing copy', () => {
    expect(describePasskeyAddError(Object.assign(new Error('x'), { name: 'InvalidStateError' }))).toEqual({
      kind: 'duplicate',
      message: PASSKEY_COPY.duplicate,
    });
    expect(describePasskeyAddError(Object.assign(new Error('x'), { name: 'PasskeyRegistrationCanceled' })).kind).toBe('cancelled');
    expect(describePasskeyAddError(new Error('Boom')).message).toBe('Boom');
  });
});
