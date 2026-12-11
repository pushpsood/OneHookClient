import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The history key locked inside the browser (OneHookBackend docs/history-restore-plan.md §5.12):
 *  - IndexedDB holds no readable copy of the key: a non-extractable key object and the PKCS#8 bytes
 *    encrypted with a per-browser non-extractable AES-GCM key;
 *  - `crypto.subtle.exportKey` is refused on both stored keys;
 *  - storing the key in a passkey, the QR export and a device copy still work.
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

import { ChatEncryptionManager, removeThisDeviceKeys, resetSharedEncryptionState } from '../lib/chat-encryption';
import { unwrapWithDeviceKey } from '../lib/ahk-wrap';
import { decodeHistoryKeyBlob } from '../lib/history-key-blob';

function readStore(store: string, key: string): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('onehook-e2ee', 4);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction(store, 'readonly').objectStore(store).get(key);
      get.onsuccess = () => resolve(get.result as Record<string, unknown> | undefined);
      get.onerror = () => reject(get.error);
    };
  });
}

/** True when `needle` appears as a contiguous run inside `haystack`. */
function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** Every byte array anywhere in a stored record. */
function byteArrays(value: unknown, out: Uint8Array[] = []): Uint8Array[] {
  if (value instanceof Uint8Array) out.push(value);
  else if (value instanceof ArrayBuffer) out.push(new Uint8Array(value));
  else if (value && typeof value === 'object' && !(value instanceof CryptoKey)) {
    for (const v of Object.values(value)) byteArrays(v, out);
  }
  return out;
}

const USER = 'user-locked';

beforeEach(() => {
  resetSharedEncryptionState();
  vi.clearAllMocks();
  api.registerDevice.mockResolvedValue({});
  api.getSelfDevices.mockResolvedValue({ devices: [] });
  api.putHistoryWrap.mockResolvedValue({});
  api.revokeDevice.mockResolvedValue(undefined);
  api.getHistoryState.mockResolvedValue({ epochs: [], activeEpoch: 0, wraps: [] });
  api.establishHistoryEpoch.mockResolvedValue({ established: true, epochs: [] });
});

afterEach(() => vi.unstubAllGlobals());

async function freshAccount(userId = USER) {
  const manager = new ChatEncryptionManager(userId);
  await manager.initialize();
  const request = api.establishHistoryEpoch.mock.calls.at(-1)![0];
  api.getHistoryState.mockResolvedValue({
    epochs: [{ epoch: 1, keyId: request.keyId, publicKey: request.publicKey, createdAt: 1 }],
    activeEpoch: 1,
    wraps: [],
  });
  return { manager, request };
}

describe('history key storage in IndexedDB', () => {
  it('stores no plaintext key bytes and refuses exportKey', async () => {
    const { manager } = await freshAccount();
    const { historyPrivateKey: pkcs8 } = await manager.exportRecoveryBundle();
    const record = (await readStore('identity-keys', USER))!;

    expect(record.historyPrivateKeyPkcs8).toBeUndefined();
    // No stored byte array contains the key, nor its 32-byte private scalar.
    const scalar = pkcs8.slice(36, 68);
    for (const bytes of byteArrays(record)) {
      expect(contains(bytes, pkcs8)).toBe(false);
      expect(contains(bytes, scalar)).toBe(false);
    }

    const historyKey = record.historyPrivateKey as CryptoKey;
    expect(historyKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', historyKey)).rejects.toThrow();

    const storage = (await readStore('browser-keys', 'history-storage-v1'))!;
    const storageKey = storage.key as CryptoKey;
    expect(storageKey.extractable).toBe(false);
    expect(storageKey.algorithm.name).toBe('AES-GCM');
    await expect(crypto.subtle.exportKey('raw', storageKey)).rejects.toThrow();
  });

  it('still hands the key to a passkey, the QR export and a device copy', async () => {
    const { manager, request } = await freshAccount('user-uses');
    const bundle = await manager.exportRecoveryBundle();
    expect(bundle.historyKeyId).toBe(request.keyId);
    expect(bundle.historyPrivateKey.length).toBeGreaterThan(100);

    // Passkey: the blob written carries the same key.
    let written: Uint8Array | undefined;
    vi.stubGlobal('navigator', {
      credentials: {
        get: vi.fn(async (options: CredentialRequestOptions) => {
          written = (options.publicKey?.extensions as { largeBlob: { write: Uint8Array } }).largeBlob.write.slice();
          return { rawId: new Uint8Array([7]).buffer, getClientExtensionResults: () => ({ largeBlob: { written: true } }) };
        }),
      },
    });
    expect((await manager.storeKeyInPasskey('Bw')).result).toBe('written');
    expect(decodeHistoryKeyBlob(written)?.pkcs8).toEqual(bundle.historyPrivateKey);

    // Device copy for another device opens back to the same key.
    const other = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey', 'deriveBits'])) as CryptoKeyPair;
    const otherSpki = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('spki', other.publicKey))));
    api.getSelfDevices.mockResolvedValue({ devices: [{ deviceId: 'dev-2', publicKey: otherSpki, platform: 'WEB', maxEnvelopeVersion: 2 }] });
    api.putHistoryWrap.mockClear();
    await manager.grantHistoryKeyToDevice('dev-2');
    const wrap = api.putHistoryWrap.mock.calls[0][0];
    const opened = await unwrapWithDeviceKey(wrap.wrappedKey, other.privateKey, {
      userId: 'user-uses',
      epoch: 1,
      method: 'DEVICE',
      wrapId: 'dev-2',
    });
    expect(opened).toEqual(bundle.historyPrivateKey);
  });
});

describe("removing this device's keys at sign-out", () => {
  it('revokes this device and deletes the account record', async () => {
    const { manager } = await freshAccount('user-forget');
    const deviceId = (await manager.recoveryIdentity()).deviceId;
    await removeThisDeviceKeys('user-forget');
    expect(api.revokeDevice).toHaveBeenCalledWith(deviceId);
    expect(await readStore('identity-keys', 'user-forget')).toBeUndefined();
  });

  it('deletes the keys even when the revoke fails', async () => {
    await freshAccount('user-forget-offline');
    api.revokeDevice.mockRejectedValue(new Error('offline'));
    await removeThisDeviceKeys('user-forget-offline');
    expect(await readStore('identity-keys', 'user-forget-offline')).toBeUndefined();
  });
});

describe('a removed device (DEVICE_REVOKED)', () => {
  it('deletes its keys, reports once, and creates no new device until the next sign-in', async () => {
    const { manager } = await freshAccount('user-removed');
    const oldDeviceId = (await manager.recoveryIdentity()).deviceId;
    const { onDeviceRevoked } = await import('../lib/chat-encryption');
    const listener = vi.fn();
    const stop = onDeviceRevoked(listener);
    resetSharedEncryptionState();
    api.registerDevice.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403, code: 'DEVICE_REVOKED' }));
    api.registerDevice.mockClear();

    await expect(new ChatEncryptionManager('user-removed').initialize()).rejects.toThrow(/removed from your account/);
    await expect(new ChatEncryptionManager('user-removed').initialize()).rejects.toThrow(/removed from your account/);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(api.registerDevice).toHaveBeenCalledTimes(1);
    expect(await readStore('identity-keys', 'user-removed')).toBeUndefined();

    // The next sign-in (shared state reset) makes a new device id.
    resetSharedEncryptionState();
    api.registerDevice.mockResolvedValue({});
    await new ChatEncryptionManager('user-removed').initialize();
    const stored = (await readStore('identity-keys', 'user-removed'))!;
    expect(stored.deviceId).toBeTruthy();
    expect(stored.deviceId).not.toBe(oldDeviceId);
    stop();
  });
});
