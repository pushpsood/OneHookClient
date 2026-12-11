import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The building blocks behind account settings:
 *  - `resetHistoryKey` ("Start over with new encryption keys"): epoch N+1, a fresh key, horizonAt = now,
 *    a DEVICE wrap in the same call, and no passkey prompt; a lost race changes nothing.
 *  - passkey status: from the Cognito list plus the PASSKEY_BLOB / PASSKEY_SIGNIN_ONLY records.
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
import { describePasskeyAddError, reconcilePasskeys, PASSKEY_COPY } from '../lib/passkey-management';
import { orphanRecords, passkeyRowAction, passkeyStatus, recoveryChecklist } from '../lib/passkey-status';

const USER = 'user-reset';

function readRecord(userId: string): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('onehook-e2ee', 4);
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
  wraps: [{ epoch: 3, method: 'PASSKEY_BLOB', wrapId: 'cred_A-1', createdAt: 3 }],
};

beforeEach(() => {
  resetSharedEncryptionState();
  vi.clearAllMocks();
  api.registerDevice.mockResolvedValue({});
  api.getSelfDevices.mockResolvedValue({ devices: [] });
  api.putHistoryWrap.mockResolvedValue({});
  api.revokeHistoryWrap.mockResolvedValue(undefined);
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
    expect(stored.historyKeySealed).toBeTruthy();
    expect(stored.historyPrivateKeyPkcs8).toBeUndefined();
    expect(await manager.holdsHistoryKey()).toBe(true);
  });

  it('asks for no passkey itself (the dialog offers that from a tap)', async () => {
    api.getHistoryState.mockResolvedValue(EPOCH_3);
    api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
    const get = vi.fn();
    vi.stubGlobal('navigator', { credentials: { get } });
    await new ChatEncryptionManager(USER).resetHistoryKey();
    expect(get).not.toHaveBeenCalled();
    expect(api.putHistoryWrap).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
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

describe('passkey status', () => {
  const blob = (epoch: number, wrapId: string) => ({ epoch, method: 'PASSKEY_BLOB' as const, wrapId });
  const signInOnly = (epoch: number, wrapId: string) => ({ epoch, method: 'PASSKEY_SIGNIN_ONLY' as const, wrapId });

  it('derives each status from the records, whatever base64 spelling Cognito uses', () => {
    expect(passkeyStatus('cred/A+1==', [blob(3, 'cred_A-1')], 3)).toBe('restores');
    expect(passkeyStatus('cred_A-1', [blob(2, 'cred_A-1')], 3)).toBe('needs-update');
    expect(passkeyStatus('cred_A-1', [], 3)).toBe('not-yet');
    expect(passkeyStatus('cred_A-1', [signInOnly(3, 'cred_A-1')], 3)).toBe('signs-in-only');
    expect(normalizeCredentialId('ab+/c==')).toBe('ab-_c');
  });

  it('offers Fix / Update only for a passkey this browser knows, on a browser holding the key', () => {
    expect(passkeyRowAction('not-yet', true, true)).toBe('fix');
    expect(passkeyRowAction('needs-update', true, true)).toBe('update');
    expect(passkeyRowAction('not-yet', false, true)).toBe('not-here');
    expect(passkeyRowAction('needs-update', true, false)).toBe('not-here');
    expect(passkeyRowAction('signs-in-only', true, true)).toBe('save-restoring');
    expect(passkeyRowAction('restores', true, true)).toBeNull();
  });

  it('ignores records of passkeys no longer in the Cognito list', () => {
    expect(orphanRecords([blob(3, 'gone'), blob(3, 'cred_A-1')], ['cred/A+1'])).toEqual([blob(3, 'gone')]);
  });

  it('finishes recovery only with a restore passkey for the active epoch; "Signs in only" never counts', () => {
    expect(recoveryChecklist(['a', 'b'], [signInOnly(3, 'a'), signInOnly(3, 'b')], 3)).toEqual({
      passkeyDone: false,
      onlySignInPasskeys: true,
      finished: false,
      passkeyAction: 'create',
    });
    expect(recoveryChecklist(['a'], [blob(2, 'a')], 3, ['a']).passkeyAction).toBe('update');
    expect(recoveryChecklist(['a'], [], 3, ['a']).passkeyAction).toBe('fix');
    expect(recoveryChecklist(['a'], [blob(3, 'a')], 3)).toMatchObject({ finished: true, passkeyAction: null });
    // A record for a passkey not in the list doesn't count.
    expect(recoveryChecklist([], [blob(3, 'a')], 3).finished).toBe(false);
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
