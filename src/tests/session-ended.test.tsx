// @vitest-environment jsdom
/**
 * Every session signs out when the account is deleted or Cognito revokes the session
 * (lib/session-ended.ts, hooks/use-session-ended.ts, hooks/use-app-notifications.ts, Login notice).
 *
 * Triggers: an ACCOUNT_CLOSED notification for the signed-in member; Amplify's token refresh failing
 * with NotAuthorizedException; the Cognito check (GetUser) rejecting the session on mount / tab shown /
 * window focused, at most once per 60 s. Network errors, timeouts and 5xx never sign out. The browser
 * that asked for the deletion keeps its own sign-out.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';

type HubCallback = (capsule: { payload: { event: string; data?: unknown } }) => void;
const hub = vi.hoisted(() => ({ listeners: [] as HubCallback[] }));
vi.mock('aws-amplify/utils', () => ({
  Hub: {
    listen: (_channel: string, cb: HubCallback) => {
      hub.listeners.push(cb);
      return () => {
        hub.listeners = hub.listeners.filter((l) => l !== cb);
      };
    },
  },
}));

const notifications = vi.hoisted(() => ({ emit: null as null | ((n: unknown) => void) }));
vi.mock('../api/notifications', () => ({
  NotificationsApi: {
    subscribe: (_userId: string, cb: (n: unknown) => void) => {
      notifications.emit = cb;
      return () => {
        notifications.emit = null;
      };
    },
  },
}));
vi.mock('../hooks/use-api', () => ({ refreshUserStateInStore: vi.fn(async () => undefined) }));
vi.mock('../store/archive-store', () => ({ refreshArchives: vi.fn(async () => undefined), noteChatActivity: vi.fn() }));

import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { useSessionEnded } from '../hooks/use-session-ended';
import { useAppNotifications } from '../hooks/use-app-notifications';
import { notificationEffect } from '../lib/notification-effects';
import {
  SESSION_CHECK_THROTTLE_MS,
  SESSION_ENDED_COPY,
  claimSessionEnd,
  clearAccountDeletionRequestedHere,
  isSessionRevokedError,
  markAccountDeletionRequestedHere,
  peekSignedOutNotice,
  releaseSessionEnd,
  requestSessionEnd,
  resetSessionEndedForTests,
  setSignedOutNotice,
} from '../lib/session-ended';

const USER = 'sub-me';
const auth = { logout: vi.fn(), checkSession: vi.fn() };
const notAuthorized = (message = 'Access Token has been revoked') =>
  Object.assign(new Error(message), { name: 'NotAuthorizedException' });

let path = '';
function PathProbe() {
  path = useLocation().pathname;
  return null;
}
const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={['/app']}>
    <PathProbe />
    {children}
  </MemoryRouter>
);

const flush = () => act(async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
});

function hubEmit(event: string, data?: unknown) {
  for (const l of [...hub.listeners]) l({ payload: { event, data } });
}

/** Node without --localstorage-file has no Web Storage in jsdom; give both an in-memory one. */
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
  resetSessionEndedForTests();
  sessionStorage.clear();
  hub.listeners = [];
  path = '';
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.logout.mockReset().mockResolvedValue(undefined);
  auth.checkSession.mockReset().mockResolvedValue('valid');
  useAppStore.setState({ isAuthenticated: true, currentUser: { id: USER } as never });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function expectSignedOut(reason: keyof typeof SESSION_ENDED_COPY) {
  expect(auth.logout).toHaveBeenCalledTimes(1);
  // A deleted account's keys are removed, not secured (lib/delete-account.ts signOutDeletedAccount).
  expect(auth.logout).toHaveBeenCalledWith(reason === 'account-closed' ? { keysAlreadyGone: true } : { userId: USER });
  expect(useAppStore.getState().isAuthenticated).toBe(false);
  expect(peekSignedOutNotice()).toBe(SESSION_ENDED_COPY[reason]);
  expect(path).toBe('/login');
}

function expectStillSignedIn() {
  expect(auth.logout).not.toHaveBeenCalled();
  expect(useAppStore.getState().isAuthenticated).toBe(true);
  expect(peekSignedOutNotice()).toBeNull();
}

describe('isSessionRevokedError', () => {
  it('is true only for NotAuthorizedException', () => {
    expect(isSessionRevokedError(notAuthorized())).toBe(true);
    expect(isSessionRevokedError(notAuthorized('User is disabled.'))).toBe(true);
    expect(isSessionRevokedError(Object.assign(new Error('x'), { name: 'NetworkError' }))).toBe(false);
    expect(isSessionRevokedError(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(false);
    expect(isSessionRevokedError(Object.assign(new Error('x'), { name: 'InternalErrorException' }))).toBe(false);
    expect(isSessionRevokedError(Object.assign(new Error('x'), { name: 'UserUnAuthenticatedException' }))).toBe(false);
    expect(isSessionRevokedError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isSessionRevokedError(undefined)).toBe(false);
  });
});

describe('ACCOUNT_CLOSED notification', () => {
  const base = { id: 'n1', userId: USER, title: '', body: '', createdAt: 1 };

  it('maps to ending the session, with no toast', () => {
    const effect = notificationEffect({ ...base, kind: 'ACCOUNT_CLOSED' });
    expect(effect.endSession).toBe('account-closed');
    expect(effect.toast).toBeUndefined();
  });

  it('signs this browser out and says the account is being deleted', async () => {
    localStorage.setItem(`onehook.mrOneHook.transcript.${USER}.member`, '[]');
    localStorage.setItem('onehook.mrOneHook.transcript.someone-else.member', '[]');
    // Amplify's remembered-device keys under a Cognito username that is not the sub.
    localStorage.setItem('CognitoIdentityServiceProvider.client.LastAuthUser', 'opaque-name');
    localStorage.setItem('CognitoIdentityServiceProvider.client.opaque-name.deviceKey', 'dk');
    renderHook(
      () => {
        useAppNotifications(USER, () => undefined);
        useSessionEnded(USER);
      },
      { wrapper }
    );
    await flush();
    act(() => notifications.emit?.({ ...base, kind: 'ACCOUNT_CLOSED' }));
    await flush();
    expectSignedOut('account-closed');
    // Nothing of the deleted account stays on this browser; other accounts keep theirs.
    expect(localStorage.getItem(`onehook.mrOneHook.transcript.${USER}.member`)).toBeNull();
    expect(localStorage.getItem('onehook.mrOneHook.transcript.someone-else.member')).toBe('[]');
    expect(localStorage.getItem('CognitoIdentityServiceProvider.client.opaque-name.deviceKey')).toBeNull();
  });

  it('is ignored for another user', async () => {
    renderHook(
      () => {
        useAppNotifications(USER, () => undefined);
        useSessionEnded(USER);
      },
      { wrapper }
    );
    await flush();
    act(() => notifications.emit?.({ ...base, userId: 'someone-else', kind: 'ACCOUNT_CLOSED' }));
    await flush();
    expectStillSignedIn();
  });

  it('does nothing on the browser that asked for the deletion', async () => {
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    markAccountDeletionRequestedHere();
    act(() => requestSessionEnd('account-closed'));
    hubEmit('tokenRefresh_failure', { error: notAuthorized() });
    await flush();
    expectStillSignedIn();
    // The delete failed: the browser is an ordinary signed-in one again.
    clearAccountDeletionRequestedHere();
    act(() => requestSessionEnd('account-closed'));
    await flush();
    expectSignedOut('account-closed');
  });
});

describe('Cognito no longer accepts the session', () => {
  it('signs out when a token refresh fails with NotAuthorizedException', async () => {
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    act(() => hubEmit('tokenRefresh_failure', { error: notAuthorized('Refresh Token has been revoked') }));
    await flush();
    expectSignedOut('revoked');
  });

  it('does not sign out when a token refresh fails for a network error or a 5xx', async () => {
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    act(() => {
      hubEmit('tokenRefresh_failure', { error: Object.assign(new Error('Network error'), { name: 'NetworkError' }) });
      hubEmit('tokenRefresh_failure', { error: Object.assign(new Error('boom'), { name: 'InternalErrorException' }) });
      hubEmit('tokenRefresh');
    });
    await flush();
    expectStillSignedIn();
  });

  it('signs out when the check on mount finds the session revoked', async () => {
    auth.checkSession.mockResolvedValue('revoked');
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    expectSignedOut('revoked');
  });

  it('keeps the session when the check cannot tell (offline, timeout, 5xx)', async () => {
    auth.checkSession.mockResolvedValue('unknown');
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    expectStillSignedIn();
  });

  it('checks again when the tab is shown or the window focused, at most once per 60 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 14, 12, 0, 0));
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    expect(auth.checkSession).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 30_000);
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(auth.checkSession).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + SESSION_CHECK_THROTTLE_MS);
    auth.checkSession.mockResolvedValue('revoked');
    act(() => window.dispatchEvent(new Event('focus')));
    await flush();
    expect(auth.checkSession).toHaveBeenCalledTimes(2);
    expectSignedOut('revoked');
  });

  it('signs out once when several triggers fire together', async () => {
    let finish: () => void = () => undefined;
    auth.logout.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    act(() => {
      requestSessionEnd('account-closed');
      hubEmit('tokenRefresh_failure', { error: notAuthorized() });
    });
    // The device-revoked path shares the same claim.
    expect(claimSessionEnd()).toBe(false);
    finish();
    await flush();
    expectSignedOut('account-closed');
    releaseSessionEnd();
  });

  it('still signs out (store, notice) when Amplify\u2019s sign-out throws', async () => {
    auth.logout.mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    act(() => hubEmit('tokenRefresh_failure', { error: notAuthorized() }));
    await flush();
    expectSignedOut('revoked');
  });

  it('stops listening once signed out of the shell', async () => {
    const { unmount } = renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    unmount();
    act(() => {
      hubEmit('tokenRefresh_failure', { error: notAuthorized() });
      requestSessionEnd('account-closed');
    });
    await flush();
    expectStillSignedIn();
  });
});

describe('the sign-in screen', () => {
  it('shows the notice once, then forgets it', async () => {
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    if (typeof globalThis.CSS === 'undefined') {
      (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = { escape: (s: string) => s };
    } else if (typeof globalThis.CSS.escape !== 'function') {
      globalThis.CSS.escape = (s: string) => s;
    }
    useAppStore.setState({ isAuthenticated: false, currentUser: null });
    const { Login } = await import('../components/auth/Login');
    const { ToastProvider } = await import('../components/common/Toast');
    setSignedOutNotice(SESSION_ENDED_COPY['account-closed']);
    render(
      <MemoryRouter initialEntries={['/login']}>
        <ToastProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );
    expect((await screen.findByTestId('signed-out-notice')).textContent).toBe(SESSION_ENDED_COPY['account-closed']);
    await flush();
    expect(peekSignedOutNotice()).toBeNull();
  });
});
