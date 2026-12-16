// @vitest-environment jsdom
/**
 * Web login lows from the audit:
 *  - a sign-out in one tab signs out every tab (lib/sign-out-sync.ts, hooks/use-sign-out-sync.ts,
 *    announced by CognitoAuthService.logout);
 *  - a skewed local clock does not sign anyone out: Cognito refusing an access token the browser still
 *    thinks is valid leads to one refresh and a second check, and only a refused refresh is "revoked"
 *    (CognitoAuthService.checkSession / hasSession).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const amplify = vi.hoisted(() => ({
  fetchAuthSession: vi.fn(),
  fetchUserAttributes: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({
  associateWebAuthnCredential: vi.fn(),
  confirmResetPassword: vi.fn(),
  confirmSignIn: vi.fn(),
  deleteWebAuthnCredential: vi.fn(),
  listWebAuthnCredentials: vi.fn(),
  resetPassword: vi.fn(),
  signIn: vi.fn(),
  ...amplify,
}));
vi.mock('../api/chat', () => ({ ChatApi: {} }));

import { initializeCognitoAuth } from '../lib/cognito-auth';
import { SIGN_OUT_STORAGE_KEY, announceSignOut, onSignedOutElsewhere, resetSignOutSyncForTests } from '../lib/sign-out-sync';
import { useSignOutSync } from '../hooks/use-sign-out-sync';
import { useAppStore } from '../store/app-store';
import { SESSION_ENDED_COPY, peekSignedOutNotice, resetSessionEndedForTests } from '../lib/session-ended';

const notAuthorized = (message: string) => Object.assign(new Error(message), { name: 'NotAuthorizedException' });
const TOKENS = { idToken: { payload: { sub: 'sub-1' } }, accessToken: { payload: { sub: 'sub-1' } } };

function auth() {
  return initializeCognitoAuth({
    userPoolId: 'ap-south-1_pool',
    clientId: 'client-id',
    region: 'ap-south-1',
    cognitoDomain: '',
    cognitoRedirectSignIn: '',
    cognitoRedirectSignOut: '',
  });
}

beforeAll(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    if (typeof window[name]?.getItem !== 'function') {
      const mem = new Map<string, string>();
      const storage = {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => void mem.set(k, String(v)),
        removeItem: (k: string) => void mem.delete(k),
        clear: () => void mem.clear(),
        key: (i: number) => Array.from(mem.keys())[i] ?? null,
        get length() {
          return mem.size;
        },
      };
      Object.defineProperty(window, name, { configurable: true, value: storage });
      Object.defineProperty(globalThis, name, { configurable: true, value: storage });
    }
  }
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSessionEndedForTests();
  resetSignOutSyncForTests();
  amplify.fetchAuthSession.mockReset();
  amplify.fetchUserAttributes.mockReset();
  amplify.signOut.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  resetSignOutSyncForTests();
  vi.restoreAllMocks();
});

describe('sign-out reaches every tab', () => {
  it('CognitoAuthService.logout announces it to the other tabs', async () => {
    const otherTab = new BroadcastChannel('onehook-auth');
    const heard = new Promise((resolve) => otherTab.addEventListener('message', (e) => resolve(e.data)));
    amplify.fetchAuthSession.mockResolvedValue({ tokens: undefined });
    await auth().logout({ keysAlreadyGone: true });
    await expect(heard).resolves.toEqual({ type: 'signed-out' });
    expect(localStorage.getItem(SIGN_OUT_STORAGE_KEY)).toBeTruthy();
    otherTab.close();
  });

  it('announces even when Amplify\u2019s sign-out fails', async () => {
    amplify.signOut.mockRejectedValue(new Error('offline'));
    await expect(auth().logout({ keysAlreadyGone: true })).rejects.toThrow('offline');
    expect(localStorage.getItem(SIGN_OUT_STORAGE_KEY)).toBeTruthy();
  });

  it('a tab hears another tab\u2019s sign-out by BroadcastChannel and by the storage event', async () => {
    const listener = vi.fn();
    const off = onSignedOutElsewhere(listener);
    const otherTab = new BroadcastChannel('onehook-auth');
    otherTab.postMessage({ type: 'signed-out' });
    await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new StorageEvent('storage', { key: SIGN_OUT_STORAGE_KEY, newValue: '123' }));
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: '1' }));
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    otherTab.close();
  });

  it('useSignOutSync drops this tab\u2019s signed-in state and says why on the sign-in screen', () => {
    useAppStore.setState({ isAuthenticated: true, currentUser: { id: 'sub-1' } as never });
    renderHook(() => useSignOutSync());
    window.dispatchEvent(new StorageEvent('storage', { key: SIGN_OUT_STORAGE_KEY, newValue: String(Date.now()) }));
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(useAppStore.getState().currentUser).toBeNull();
    expect(peekSignedOutNotice()).toBe(SESSION_ENDED_COPY.revoked);
  });

  it('the announcing tab does not hear itself', () => {
    const listener = vi.fn();
    const off = onSignedOutElsewhere(listener);
    announceSignOut();
    expect(listener).not.toHaveBeenCalled();
    off();
  });
});

describe('a skewed clock is not a sign-out', () => {
  it('Cognito refusing a token the local clock thinks is valid: refresh once, then valid', async () => {
    amplify.fetchUserAttributes
      .mockRejectedValueOnce(notAuthorized('Access Token has expired'))
      .mockResolvedValueOnce({ sub: 'sub-1' });
    amplify.fetchAuthSession.mockResolvedValue({ tokens: TOKENS });
    await expect(auth().checkSession()).resolves.toBe('valid');
    expect(amplify.fetchAuthSession).toHaveBeenCalledWith({ forceRefresh: true });
  });

  it('a refused refresh is still revoked', async () => {
    amplify.fetchUserAttributes.mockRejectedValue(notAuthorized('Access Token has been revoked'));
    // Amplify answers a NotAuthorizedException refresh with no tokens.
    amplify.fetchAuthSession.mockResolvedValue({ tokens: undefined });
    await expect(auth().checkSession()).resolves.toBe('revoked');
  });

  it('a network failure during the refresh is unknown, never revoked', async () => {
    amplify.fetchUserAttributes.mockRejectedValue(notAuthorized('Access Token has expired'));
    amplify.fetchAuthSession.mockRejectedValue(Object.assign(new Error('Network error'), { name: 'NetworkError' }));
    await expect(auth().checkSession()).resolves.toBe('unknown');
  });

  it('start-up keeps a session whose check cannot tell (offline) and drops one with no tokens', async () => {
    amplify.fetchAuthSession.mockResolvedValue({ tokens: TOKENS });
    amplify.fetchUserAttributes.mockRejectedValue(Object.assign(new Error('Network error'), { name: 'NetworkError' }));
    await expect(auth().hasSession()).resolves.toBe(true);
    amplify.fetchAuthSession.mockResolvedValue({ tokens: undefined });
    await expect(auth().hasSession()).resolves.toBe(false);
  });
});
