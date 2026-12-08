import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The history key stored IN a passkey (largeBlob) and the per-device passkey (PRF) copies:
 *  - the blob format, shared with iOS (the vector below is decoded by the iOS tests too);
 *  - restoring from the blob a sign-in or restore prompt returned, and refusing another account's;
 *  - a passkey holding several PRF copies, one per device whose PRF value differs.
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
vi.mock('../lib/passkey-prf', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/passkey-prf')>()),
  isPrfSupported: vi.fn(async () => false),
}));

import { ChatEncryptionManager, normalizeCredentialId, resetSharedEncryptionState } from '../lib/chat-encryption';
import {
  credentialIdOfCopy,
  decodeHistoryKeyBlob,
  encodeHistoryKeyBlob,
  newPrfCopyId,
} from '../lib/history-key-blob';
import { sealHistoryKeyToPrf } from '../lib/history-key-prf';
import { rememberSignInPrf } from '../lib/sign-in-prf';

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

/** Shared with iOS (HistoryKeyBlobTests): this exact text must decode to the same fields there. */
export const SHARED_BLOB_VECTOR = '{"v":1,"u":"user-vector","e":2,"k":"hk-vector-2","p":"AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="}';

describe('history key blob format', () => {
  it('round-trips and decodes the shared vector', () => {
    const pkcs8 = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const decoded = decodeHistoryKeyBlob(new TextEncoder().encode(SHARED_BLOB_VECTOR));
    expect(decoded).toEqual({ userId: 'user-vector', epoch: 2, keyId: 'hk-vector-2', pkcs8 });
    expect(decodeHistoryKeyBlob(encodeHistoryKeyBlob(decoded!))).toEqual(decoded);
  });

  it('refuses a missing, foreign or malformed blob without throwing', () => {
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
    expect(decodeHistoryKeyBlob(null)).toBeNull();
    expect(decodeHistoryKeyBlob(new TextEncoder().encode('onehook-largeblob-test 2026'))).toBeNull();
    expect(decodeHistoryKeyBlob(enc({ v: 2, u: 'u', e: 1, k: 'k', p: 'AAAA' }))).toBeNull();
    expect(decodeHistoryKeyBlob(enc({ v: 1, u: 'u', e: 0, k: 'k', p: btoa('x'.repeat(40)) }))).toBeNull();
    expect(decodeHistoryKeyBlob(enc({ v: 1, u: 'u', e: 1, k: 'k', p: '***' }))).toBeNull();
  });

  it('names per-device PRF copies after their passkey', () => {
    const id = newPrfCopyId('cred_A-1');
    expect(id).toMatch(/^cred_A-1~[A-Za-z0-9_-]{8}$/);
    expect(newPrfCopyId('cred_A-1')).not.toBe(id);
    expect(credentialIdOfCopy(id)).toBe('cred_A-1');
    expect(credentialIdOfCopy('cred_A-1')).toBe('cred_A-1');
    expect(normalizeCredentialId('cred/A+1==')).toBe(normalizeCredentialId(id));
  });
});

describe('restoring from a passkey', () => {
  /** A real key on a "source" account, and the history state a new device sees for it. */
  async function sourceKey(userId: string) {
    api.getHistoryState.mockResolvedValue({ epochs: [], activeEpoch: 0, wraps: [] });
    api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
    await new ChatEncryptionManager(userId).resetHistoryKey();
    const request = api.establishHistoryEpoch.mock.calls.at(-1)![0];
    const record = (await readRecord(userId))!;
    return {
      pkcs8: record.historyPrivateKeyPkcs8 as Uint8Array,
      keyId: request.keyId as string,
      state: (wraps: unknown[] = []) => ({
        epochs: [{ epoch: 1, keyId: request.keyId, publicKey: request.publicKey, createdAt: 1 }],
        activeEpoch: 1,
        wraps,
      }),
    };
  }

  beforeEach(() => {
    resetSharedEncryptionState();
    vi.clearAllMocks();
    api.registerDevice.mockResolvedValue({});
    api.getSelfDevices.mockResolvedValue({ devices: [] });
    api.putHistoryWrap.mockResolvedValue({});
    api.revokeHistoryWrap.mockResolvedValue(undefined);
  });

  it('opens the key stored in the passkey, then gives this device a PRF copy', async () => {
    const src = await sourceKey('user-blob');
    const blob = encodeHistoryKeyBlob({ userId: 'user-new', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    api.getHistoryState.mockResolvedValue(src.state());
    const manager = new ChatEncryptionManager('user-new');
    await manager.initialize();
    api.putHistoryWrap.mockClear();

    const secret = new Uint8Array(32).fill(9);
    expect(await manager.unlockHistoryKey(async () => ({ credentialId: 'cred-1', secret, blob }))).toBe('prf');
    expect(await manager.holdsHistoryKey()).toBe(true);
    expect(api.putHistoryWrap).toHaveBeenCalledWith(
      expect.objectContaining({ epoch: 1, method: 'PRF', wrapId: expect.stringMatching(/^cred-1~/) })
    );
  });

  it("refuses another account's stored key and says so", async () => {
    const src = await sourceKey('user-other-src');
    const blob = encodeHistoryKeyBlob({ userId: 'someone-else', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    api.getHistoryState.mockResolvedValue(src.state());
    const manager = new ChatEncryptionManager('user-other');
    await manager.initialize();

    expect(await manager.unlockHistoryKey(async () => ({ credentialId: 'cred-1', secret: null, blob }))).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('other-account');
    expect(await manager.holdsHistoryKey()).toBe(false);
  });

  it('tries every PRF copy of the passkey: the one this device made opens', async () => {
    const src = await sourceKey('user-copies-src');
    const iphone = new Uint8Array(32).fill(1);
    const mac = new Uint8Array(32).fill(2);
    api.getHistoryState.mockResolvedValue(
      src.state([
        { epoch: 1, method: 'PRF', wrapId: 'cred-1', wrappedKey: await sealHistoryKeyToPrf(src.pkcs8, src.keyId, iphone), createdAt: 1 },
        { epoch: 1, method: 'PRF', wrapId: 'cred-1~macmacma', wrappedKey: await sealHistoryKeyToPrf(src.pkcs8, src.keyId, mac), createdAt: 2 },
      ])
    );
    const manager = new ChatEncryptionManager('user-copies');
    await manager.initialize();
    api.putHistoryWrap.mockClear();

    expect(await manager.unlockHistoryKey(async () => ({ credentialId: 'cred-1', secret: mac, blob: null }))).toBe('prf');
    // Its value already opens a copy: no new one.
    expect(api.putHistoryWrap).not.toHaveBeenCalledWith(expect.objectContaining({ method: 'PRF' }));
  });

  it('explains a passkey with no copy for this device', async () => {
    const src = await sourceKey('user-nocopy-src');
    api.getHistoryState.mockResolvedValue(
      src.state([
        { epoch: 1, method: 'PRF', wrapId: 'cred-1', wrappedKey: await sealHistoryKeyToPrf(src.pkcs8, src.keyId, new Uint8Array(32).fill(1)), createdAt: 1 },
      ])
    );
    const manager = new ChatEncryptionManager('user-nocopy');
    await manager.initialize();
    const read = { credentialId: 'cred-1', secret: new Uint8Array(32).fill(2), blob: null };
    expect(await manager.unlockHistoryKey(async () => read)).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('no-copy-here');
    expect(await manager.unlockHistoryKey(async () => null)).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('cancelled');
  });

  it('offers to update a sign-in passkey that still holds the key from before a reset', async () => {
    const src = await sourceKey('user-stale');
    api.getHistoryState.mockResolvedValue(src.state());
    const manager = new ChatEncryptionManager('user-stale');
    const old = encodeHistoryKeyBlob({ userId: 'user-stale', epoch: 1, keyId: 'hk-before-reset', pkcs8: src.pkcs8 });
    rememberSignInPrf({ credentialId: 'cred-1', secret: null, blob: old, at: Date.now() });
    expect(await manager.unlockHistoryKey()).toBe('already-held');
    expect(manager.passkeyToUpdate).toEqual({ credentialId: 'cred-1', epoch: 1 });

    // Current key, or another account's passkey: nothing to offer.
    const current = encodeHistoryKeyBlob({ userId: 'user-stale', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    rememberSignInPrf({ credentialId: 'cred-1', secret: null, blob: current, at: Date.now() });
    await manager.unlockHistoryKey();
    expect(manager.passkeyToUpdate).toBeNull();
    rememberSignInPrf({ credentialId: 'cred-1', secret: null, blob: encodeHistoryKeyBlob({ userId: 'x', epoch: 1, keyId: 'k', pkcs8: src.pkcs8 }), at: Date.now() });
    await manager.unlockHistoryKey();
    expect(manager.passkeyToUpdate).toBeNull();
  });

  it('removing a passkey removes every copy it holds', async () => {
    api.getHistoryState.mockResolvedValue({
      epochs: [{ epoch: 1, keyId: 'hk', publicKey: 'p', createdAt: 1 }],
      activeEpoch: 1,
      wraps: [
        { epoch: 1, method: 'PRF', wrapId: 'cred-1', wrappedKey: 'a', createdAt: 1 },
        { epoch: 1, method: 'PRF', wrapId: 'cred-1~abcdefgh', wrappedKey: 'b', createdAt: 2 },
        { epoch: 1, method: 'PRF', wrapId: 'cred-2', wrappedKey: 'c', createdAt: 3 },
      ],
    });
    const manager = new ChatEncryptionManager('user-revoke');
    expect(await manager.revokePasskeyUnlock('cred-1')).toBe(true);
    expect(api.revokeHistoryWrap.mock.calls.map((c) => c[2])).toEqual(['cred-1', 'cred-1~abcdefgh']);
    expect((await manager.historyUnlockMethods()).prfWrapIds).toEqual(['cred-1', 'cred-2']);
  });
});
