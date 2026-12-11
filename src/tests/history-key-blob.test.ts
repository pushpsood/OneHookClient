import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The history key stored IN a passkey (largeBlob) and the passkey status records
 * (OneHookBackend docs/history-restore-plan.md §3, §4.3, §5.5, §5.7, §11):
 *  - the blob format, shared with iOS and Android (the vector below is decoded there too), and its size
 *    limit: the encoder refuses 1 KB or more, the decoder reads up to 4 KB;
 *  - restoring from the blob a sign-in or restore prompt returned, and the reasons when it can't;
 *  - the restore prompt is limited to restore passkeys, and there is no prompt without one;
 *  - storing the key records PASSKEY_BLOB or PASSKEY_SIGNIN_ONLY; removing a passkey deletes its
 *    records on every epoch.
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

import { ChatEncryptionManager, resetSharedEncryptionState } from '../lib/chat-encryption';
import {
  HISTORY_BLOB_MAX_BYTES,
  HISTORY_BLOB_MAX_DECODE_BYTES,
  assertBlobSize,
  decodeHistoryKeyBlob,
  encodeHistoryKeyBlob,
} from '../lib/history-key-blob';
import { rememberSignInPasskey } from '../lib/sign-in-passkey';

/** Shared with iOS (HistoryKeyBlobTests) and Android: this exact text must decode to the same fields there. */
export const SHARED_BLOB_VECTOR = '{"v":1,"u":"user-vector","e":2,"k":"hk-vector-2","p":"AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA="}';

async function realPkcs8(): Promise<Uint8Array> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  return new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
}

describe('history key blob format', () => {
  it('round-trips and decodes the shared vector', () => {
    const pkcs8 = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const vector = new TextEncoder().encode(SHARED_BLOB_VECTOR);
    const decoded = decodeHistoryKeyBlob(vector);
    expect(decoded).toEqual({ userId: 'user-vector', epoch: 2, keyId: 'hk-vector-2', pkcs8 });
    expect(decodeHistoryKeyBlob(encodeHistoryKeyBlob(decoded!))).toEqual(decoded);
    expect(encodeHistoryKeyBlob(decoded!)).toEqual(vector);
    expect(vector.length).toBeLessThan(HISTORY_BLOB_MAX_BYTES);
  });

  it('refuses a missing, foreign or malformed blob without throwing', () => {
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
    expect(decodeHistoryKeyBlob(null)).toBeNull();
    expect(decodeHistoryKeyBlob(new TextEncoder().encode('onehook-largeblob-test 2026'))).toBeNull();
    expect(decodeHistoryKeyBlob(enc({ v: 2, u: 'u', e: 1, k: 'k', p: 'AAAA' }))).toBeNull();
    expect(decodeHistoryKeyBlob(enc({ v: 1, u: 'u', e: 0, k: 'k', p: btoa('x'.repeat(40)) }))).toBeNull();
    expect(decodeHistoryKeyBlob(enc({ v: 1, u: 'u', e: 1, k: 'k', p: '***' }))).toBeNull();
  });

  it('stays under 1 KB with a real P-256 key and the longest allowed values', async () => {
    const encoded = encodeHistoryKeyBlob({
      userId: 'u'.repeat(128),
      keyId: 'k'.repeat(128),
      epoch: 2_147_483_647,
      pkcs8: await realPkcs8(),
    });
    expect(encoded.length).toBeLessThan(1024);
  });

  it('refuses to encode 1 KB or more', async () => {
    const pkcs8 = await realPkcs8();
    expect(() => encodeHistoryKeyBlob({ userId: 'u'.repeat(900), keyId: 'k', epoch: 1, pkcs8 })).toThrow(/too large/);
    expect(() => assertBlobSize(new Uint8Array(1024))).toThrow();
    expect(() => assertBlobSize(new Uint8Array(1023))).not.toThrow();
  });

  it('decodes blobs up to 4 KB (same as iOS and Android) and nothing larger', async () => {
    const pkcs8 = await realPkcs8();
    const p = btoa(String.fromCharCode(...pkcs8));
    const text = (u: string) => JSON.stringify({ v: 1, u, e: 1, k: 'k', p });
    const base = text('').length;
    const at4096 = new TextEncoder().encode(text('u'.repeat(HISTORY_BLOB_MAX_DECODE_BYTES - base)));
    expect(at4096.length).toBe(4096);
    expect(decodeHistoryKeyBlob(at4096)?.epoch).toBe(1);
    const over = new TextEncoder().encode(text('u'.repeat(HISTORY_BLOB_MAX_DECODE_BYTES - base + 1)));
    expect(decodeHistoryKeyBlob(over)).toBeNull();
  });
});

describe('restoring from a passkey', () => {
  /** A real key on a "source" account, and the history state a new device sees for it. */
  async function sourceKey(userId: string) {
    api.getHistoryState.mockResolvedValue({ epochs: [], activeEpoch: 0, wraps: [] });
    api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
    const source = new ChatEncryptionManager(userId);
    await source.resetHistoryKey();
    const request = api.establishHistoryEpoch.mock.calls.at(-1)![0];
    const bundle = await source.exportRecoveryBundle();
    return {
      pkcs8: bundle.historyPrivateKey,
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

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the key stored in the sign-in passkey and publishes a device copy, with no prompt', async () => {
    const src = await sourceKey('user-blob');
    const blob = encodeHistoryKeyBlob({ userId: 'user-new', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    api.getHistoryState.mockResolvedValue(src.state());
    const manager = new ChatEncryptionManager('user-new');
    await manager.initialize();
    api.putHistoryWrap.mockClear();

    rememberSignInPasskey({ credentialId: 'cred-1', blob, at: Date.now() });
    const prompt = vi.fn();
    expect(await manager.unlockHistoryKey(prompt)).toBe('passkey');
    expect(prompt).not.toHaveBeenCalled();
    expect(await manager.holdsHistoryKey()).toBe(true);
    expect(api.putHistoryWrap).toHaveBeenCalledWith(expect.objectContaining({ epoch: 1, method: 'DEVICE' }));
  });

  it('asks only the restore passkeys of the active epoch', async () => {
    const src = await sourceKey('user-ask-src');
    const blob = encodeHistoryKeyBlob({ userId: 'user-ask', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    api.getHistoryState.mockResolvedValue(
      src.state([
        { epoch: 1, method: 'PASSKEY_BLOB', wrapId: 'cred-1', createdAt: 1 },
        { epoch: 1, method: 'PASSKEY_SIGNIN_ONLY', wrapId: 'cred-2', createdAt: 1 },
      ])
    );
    const manager = new ChatEncryptionManager('user-ask');
    await manager.initialize();
    const prompt = vi.fn(async () => ({ credentialId: 'cred-1', blob }));
    expect(await manager.unlockHistoryKey(prompt)).toBe('passkey');
    expect(prompt).toHaveBeenCalledWith(['cred-1']);
  });

  it('shows no prompt when the account has no restore passkey', async () => {
    const src = await sourceKey('user-none-src');
    api.getHistoryState.mockResolvedValue(src.state([{ epoch: 1, method: 'PASSKEY_SIGNIN_ONLY', wrapId: 'cred-2', createdAt: 1 }]));
    const manager = new ChatEncryptionManager('user-none');
    await manager.initialize();
    const prompt = vi.fn();
    expect(await manager.unlockHistoryKey(prompt)).toBe('unavailable');
    expect(prompt).not.toHaveBeenCalled();
    expect(manager.lastPasskeyNote).toBeNull();
  });

  it("says why: another account's key, an older key, or a passkey that isn't here", async () => {
    const src = await sourceKey('user-why-src');
    api.getHistoryState.mockResolvedValue(src.state([{ epoch: 1, method: 'PASSKEY_BLOB', wrapId: 'cred-1', createdAt: 1 }]));
    const manager = new ChatEncryptionManager('user-why');
    await manager.initialize();

    const other = encodeHistoryKeyBlob({ userId: 'someone-else', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    expect(await manager.unlockHistoryKey(async () => ({ credentialId: 'cred-1', blob: other }))).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('other-account');

    const older = encodeHistoryKeyBlob({ userId: 'user-why', epoch: 1, keyId: 'hk-before-reset', pkcs8: src.pkcs8 });
    expect(await manager.unlockHistoryKey(async () => ({ credentialId: 'cred-1', blob: older }))).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('older-key');

    expect(await manager.unlockHistoryKey(async () => null)).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('not-here');
    expect(await manager.unlockHistoryKey(async () => ({ credentialId: 'cred-1', blob: null }))).toBe('unavailable');
    expect(manager.lastPasskeyNote).toBe('not-here');
    expect(await manager.holdsHistoryKey()).toBe(false);
  });

  it('offers to update a sign-in passkey that still holds the key from before a reset', async () => {
    const src = await sourceKey('user-stale');
    api.getHistoryState.mockResolvedValue(src.state());
    const manager = new ChatEncryptionManager('user-stale');
    const old = encodeHistoryKeyBlob({ userId: 'user-stale', epoch: 1, keyId: 'hk-before-reset', pkcs8: src.pkcs8 });
    rememberSignInPasskey({ credentialId: 'cred-1', blob: old, at: Date.now() });
    expect(await manager.unlockHistoryKey()).toBe('already-held');
    expect(manager.passkeyToUpdate).toEqual({ credentialId: 'cred-1', epoch: 1 });

    // Current key, or another account's passkey: nothing to offer.
    const current = encodeHistoryKeyBlob({ userId: 'user-stale', epoch: 1, keyId: src.keyId, pkcs8: src.pkcs8 });
    rememberSignInPasskey({ credentialId: 'cred-1', blob: current, at: Date.now() });
    await manager.unlockHistoryKey();
    expect(manager.passkeyToUpdate).toBeNull();
    rememberSignInPasskey({ credentialId: 'cred-1', blob: encodeHistoryKeyBlob({ userId: 'x', epoch: 1, keyId: 'k', pkcs8: src.pkcs8 }), at: Date.now() });
    await manager.unlockHistoryKey();
    expect(manager.passkeyToUpdate).toBeNull();
  });

  it('records PASSKEY_BLOB when the passkey stored the key, and drops its signs-in-only record', async () => {
    const src = await sourceKey('user-store');
    const signInOnly = { epoch: 1, method: 'PASSKEY_SIGNIN_ONLY', wrapId: 'cred-1', createdAt: 1 };
    api.getHistoryState.mockResolvedValue(src.state([signInOnly]));
    const get = vi.fn(async (options: CredentialRequestOptions) => {
      const write = (options.publicKey?.extensions as { largeBlob?: { write?: Uint8Array } }).largeBlob?.write;
      expect(decodeHistoryKeyBlob(write)?.keyId).toBe(src.keyId);
      expect(options.publicKey?.extensions).not.toHaveProperty('prf');
      return { rawId: new Uint8Array([1, 2, 3]).buffer, getClientExtensionResults: () => ({ largeBlob: { written: true } }) };
    });
    vi.stubGlobal('navigator', { credentials: { get } });

    const outcome = await new ChatEncryptionManager('user-store').storeKeyInPasskey('AQID');
    expect(outcome).toEqual({ result: 'written', credentialId: 'AQID' });
    expect(api.putHistoryWrap).toHaveBeenCalledWith({ epoch: 1, method: 'PASSKEY_BLOB', wrapId: 'AQID' });
    expect(api.revokeHistoryWrap).not.toHaveBeenCalled(); // cred-1's record is another passkey's

    api.getHistoryState.mockResolvedValue(src.state([{ ...signInOnly, wrapId: 'AQID' }]));
    await new ChatEncryptionManager('user-store').storeKeyInPasskey('AQID');
    expect(api.revokeHistoryWrap).toHaveBeenCalledWith(1, 'PASSKEY_SIGNIN_ONLY', 'AQID');
  });

  it('records PASSKEY_SIGNIN_ONLY when the provider can’t store data, and nothing when cancelled', async () => {
    const src = await sourceKey('user-decline');
    api.getHistoryState.mockResolvedValue(src.state());
    const get = vi.fn(async () => ({ rawId: new Uint8Array([9]).buffer, getClientExtensionResults: () => ({ largeBlob: { written: false } }) }));
    vi.stubGlobal('navigator', { credentials: { get } });
    const manager = new ChatEncryptionManager('user-decline');
    expect((await manager.storeKeyInPasskey('CQ')).result).toBe('unsupported');
    expect(api.putHistoryWrap).toHaveBeenCalledWith({ epoch: 1, method: 'PASSKEY_SIGNIN_ONLY', wrapId: 'CQ' });

    api.putHistoryWrap.mockClear();
    get.mockRejectedValueOnce(Object.assign(new Error('closed'), { name: 'NotAllowedError' }));
    expect((await manager.storeKeyInPasskey('CQ')).result).toBe('cancelled');
    expect(api.putHistoryWrap).not.toHaveBeenCalled();
  });

  it('removing a passkey deletes its records on every epoch', async () => {
    api.getHistoryState.mockResolvedValue({
      epochs: [
        { epoch: 1, keyId: 'hk1', publicKey: 'p', createdAt: 1 },
        { epoch: 2, keyId: 'hk2', publicKey: 'p', createdAt: 2 },
      ],
      activeEpoch: 2,
      wraps: [
        { epoch: 2, method: 'PASSKEY_BLOB', wrapId: 'cred_A-1', createdAt: 1 },
        { epoch: 2, method: 'PASSKEY_BLOB', wrapId: 'cred-2', createdAt: 3 },
      ],
    });
    api.revokeHistoryWrap.mockRejectedValueOnce(Object.assign(new Error('nf'), { status: 404 }));
    await new ChatEncryptionManager('user-revoke').revokePasskeyRecords('cred/A+1==');
    const calls = api.revokeHistoryWrap.mock.calls.map((c) => c.join('|')).sort();
    expect(calls).toEqual(['1|PASSKEY_BLOB|cred_A-1', '1|PASSKEY_SIGNIN_ONLY|cred_A-1', '2|PASSKEY_BLOB|cred_A-1']);
  });
});
