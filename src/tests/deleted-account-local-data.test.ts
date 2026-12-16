// @vitest-environment jsdom
import 'fake-indexeddb/auto';
/**
 * After an account is deleted, this browser keeps nothing of it (audit #19, web): the device key and
 * history key (IndexedDB), the "Continue as" entry, and every localStorage / sessionStorage entry of
 * the account, including Amplify's remembered-device keys. Other accounts on the browser keep theirs.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/chat', () => ({ ChatApi: {} }));

import { clearDeletedAccountLocalData } from '../lib/deleted-account-cleanup';
import { loadRememberedAccounts, recordSignIn } from '../lib/remembered-accounts';
import { STORAGE_KEY_LAST_COORDS } from '../utils/location';
import { getCachedMediaPreview, setCachedMediaPreview } from '../utils/profile-image';
import { useAppStore } from '../store/app-store';

const SUB = '3f6c1a2e-0000-4000-8000-00000000a11c';
const OTHER = '9b2d7e4f-0000-4000-8000-0000000b0b00';
const CLIENT = 'client123';

function memoryStorage(): Storage {
  const mem = new Map<string, string>();
  return {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() {
      return mem.size;
    },
  };
}

function idb<T>(run: (db: IDBDatabase) => IDBRequest<T> | null, mode: IDBTransactionMode = 'readonly'): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('onehook-e2ee', 4);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('identity-keys', { keyPath: 'userId' });
      open.result.createObjectStore('browser-keys', { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = run(open.result);
      if (!req) return resolve(undefined);
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    };
  });
}
const putIdentity = (userId: string) =>
  idb((db) => db.transaction('identity-keys', 'readwrite').objectStore('identity-keys').put({ userId, deviceId: `d-${userId}` }), 'readwrite');
const getIdentity = (userId: string) =>
  idb((db) => db.transaction('identity-keys', 'readonly').objectStore('identity-keys').get(userId));
const putBrowserKey = () =>
  idb((db) => db.transaction('browser-keys', 'readwrite').objectStore('browser-keys').put({ id: 'history-storage-v1', key: 'k' }), 'readwrite');
const getBrowserKey = () =>
  idb((db) => db.transaction('browser-keys', 'readonly').objectStore('browser-keys').get('history-storage-v1'));

beforeAll(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    if (typeof window[name]?.getItem !== 'function') {
      const storage = memoryStorage();
      Object.defineProperty(window, name, { configurable: true, value: storage });
      Object.defineProperty(globalThis, name, { configurable: true, value: storage });
    }
  }
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('clearDeletedAccountLocalData', () => {
  it('removes every local trace of the deleted account and nothing of another', async () => {
    await putIdentity(SUB);
    await putIdentity(OTHER);
    await putBrowserKey();
    recordSignIn({ username: 'asha', sub: SUB, displayName: 'Asha', hasPasskey: true, passkeyUserHandle: 'aGFuZGxl' }, 2_000);
    recordSignIn({ username: 'ravi', sub: OTHER, displayName: 'Ravi', hasPasskey: false }, 1_000);

    const mine = [
      `onehook.mrOneHook.transcript.${SUB}.member`,
      `onehook.mrOneHook.session.${SUB}.member`,
      `onehook.mrOneHook.prefs.memory.${SUB}`,
      `onehook-presence-credential:${SUB}`,
      `onehook.knownPasskeys.${SUB}`,
      `onehook.secondPasskeyNudge.dismissed.${SUB}`,
      `onehook.chat.reactionUsage.${SUB}`,
      `onehook.guard.firstLikeDay.${SUB}`,
      `onehook.onboarding.ageBlocked.${SUB}`,
      `CognitoIdentityServiceProvider.${CLIENT}.asha.deviceKey`,
      `CognitoIdentityServiceProvider.${CLIENT}.asha.deviceGroupKey`,
      `CognitoIdentityServiceProvider.${CLIENT}.asha.randomPasswordKey`,
      STORAGE_KEY_LAST_COORDS,
    ];
    const theirs = [
      `onehook.mrOneHook.transcript.${OTHER}.member`,
      `CognitoIdentityServiceProvider.${CLIENT}.ravi.deviceKey`,
      'onehook_app_theme',
    ];
    for (const key of [...mine, ...theirs]) localStorage.setItem(key, '1');
    localStorage.setItem('oh.passkeyNamesReported.v1', JSON.stringify({ aGFuZGxl: 'asha', b3RoZXI: 'ravi' }));
    sessionStorage.setItem(`media_prev_${SUB}|profiles/x.jpg`, 'data:image/png;base64,AAAA');
    sessionStorage.setItem(`media_prev_${OTHER}|profiles/y.jpg`, 'data:image/png;base64,BBBB');
    useAppStore.setState({ currentUser: { id: SUB } as never });
    setCachedMediaPreview('profiles/x.jpg', 'blob:mine');

    await clearDeletedAccountLocalData({ sub: SUB, usernames: [], passkeyUserHandle: null });

    for (const key of mine) expect(localStorage.getItem(key), key).toBeNull();
    for (const key of theirs) expect(localStorage.getItem(key), key).toBe('1');
    expect(JSON.parse(localStorage.getItem('oh.passkeyNamesReported.v1')!)).toEqual({ b3RoZXI: 'ravi' });
    expect(sessionStorage.getItem(`media_prev_${SUB}|profiles/x.jpg`)).toBeNull();
    expect(sessionStorage.getItem(`media_prev_${OTHER}|profiles/y.jpg`)).not.toBeNull();
    expect(getCachedMediaPreview('profiles/x.jpg')).toBeUndefined();
    expect(loadRememberedAccounts().map((a) => a.sub)).toEqual([OTHER]);
    // Device key and history key gone; the other account's and the per-browser storage key stay.
    expect(await getIdentity(SUB)).toBeUndefined();
    expect(await getIdentity(OTHER)).toBeTruthy();
    expect(await getBrowserKey()).toBeTruthy();
  });

  it('never throws, even without storage or a key store', async () => {
    await expect(
      clearDeletedAccountLocalData({ sub: SUB }, { local: null, session: null, deleteKeys: async () => Promise.reject(new Error('x')) })
    ).resolves.toBeUndefined();
    await expect(clearDeletedAccountLocalData({ sub: '' })).resolves.toBeUndefined();
  });
});
