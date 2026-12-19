// @vitest-environment jsdom
/**
 * Every source of a suspension or ban refusal (lib/account-restricted.ts, lib/existing-account.ts;
 * OneHookBackend/docs/contracts/ban-appeals.md):
 *
 *  - the sign-in refusal "PreTokenGeneration failed with error ACCOUNT_BANNED;ticket=<t>." /
 *    "…ACCOUNT_SUSPENDED:<untilMs>;ticket=<t>." (the ticket may be absent; the older parsing of the code
 *    and `until` is unchanged), which opens the restricted screen from the sign-in form;
 *  - RegisterPhone's 403 `{code, until?, appealTicket}` (an account, or the ban ledger);
 *  - mid-session (#24): any member REST route's 403 `{code, signOut: true, until?}` (through the SDK
 *    middleware), AppSync `errorInfo.reason` (calls, subscriptions, Amplify's shapes), and the
 *    `ACCOUNT_RESTRICTED` notification. Each signs out KEEPING the message keys (the same sign-out as
 *    SIGNED_OUT) and shows the restricted screen without a ticket.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ fetchAuthSession: vi.fn() }));
vi.mock('aws-amplify/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('aws-amplify/auth')>()),
  fetchAuthSession: mocks.fetchAuthSession,
}));
vi.mock('aws-amplify/utils', () => ({ Hub: { listen: () => () => undefined } }));
const notifications = vi.hoisted(() => ({ emit: null as null | ((n: unknown) => void) }));
vi.mock('../api/notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/notifications')>();
  return {
    ...actual,
    NotificationsApi: {
      subscribe: (_userId: string, cb: (n: unknown) => void) => {
        notifications.emit = cb;
        return () => {
          notifications.emit = null;
        };
      },
    },
  };
});
const appsync = vi.hoisted(() => ({
  queries: [] as string[],
  handlers: [] as { next: (v: unknown) => void; error: (e: unknown) => void }[],
}));
vi.mock('../api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/chat')>();
  return {
    ...actual,
    appSyncClient: () => ({
      graphql: ({ query }: { query: string }) => {
        appsync.queries.push(query);
        return {
          subscribe: (h: { next: (v: unknown) => void; error: (e: unknown) => void }) => {
            appsync.handlers.push(h);
            return { unsubscribe: () => undefined };
          },
        };
      },
    }),
  };
});
vi.mock('../hooks/use-api', () => ({ refreshUserStateInStore: vi.fn(async () => undefined) }));
vi.mock('../store/archive-store', () => ({ refreshArchives: vi.fn(async () => undefined), noteChatActivity: vi.fn() }));

import { ToastProvider } from '../components/common/Toast';
import { Login } from '../components/auth/Login';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { useSessionEnded } from '../hooks/use-session-ended';
import { useAppNotifications } from '../hooks/use-app-notifications';
import { notificationEffect } from '../lib/notification-effects';
import { peekSignedOutNotice, resetSessionEndedForTests } from '../lib/session-ended';
import { signInRefusalMessage, signInRestriction, SIGN_IN_REFUSAL_COPY } from '../lib/existing-account';
import {
  ACCOUNT_RESTRICTED_COPY,
  accountRestrictedRefusal,
  subjectFromKind,
  onAccountRestricted,
  registrationRestriction,
  reportAccountRestricted,
  reportingRestriction,
  restrictionFromLocationState,
} from '../lib/account-restricted';
import { reportIfSessionEnded } from '../lib/chat-refusals';
import { GraphQLOperationError, toGraphQLError } from '../api/graphql-error';
import { ApiError } from '../lib/api-client';
import { AppealsApi } from '../api/appeals';
import { IdentityApi } from '../api/identity';
import { sdkClient } from '../api/sdk-client';

const USER = 'sub-me';
const UNTIL = 1_924_000_000_000;
const TICKET = 'eyJ2IjoxLCJzIjoidSJ9.c2lnX19tYWMtLQ';
const lambda = (trigger: string, code: string) => new Error(`${trigger} failed with error ${code}.`);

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
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// ── Sign-in refusal ──────────────────────────────────────────────────────────────────────────────

describe('the sign-in refusal (auth-router)', () => {
  it('ACCOUNT_BANNED;ticket=<t>: banned, with the ticket (Cognito\u2019s closing "." is not part of it)', () => {
    expect(signInRestriction(lambda('PreTokenGeneration', `ACCOUNT_BANNED;ticket=${TICKET}`))).toEqual({
      state: 'BANNED',
      ticket: TICKET,
      subject: 'account',
      source: 'sign-in',
    });
  });

  it('ACCOUNT_SUSPENDED:<untilMs>;ticket=<t>: suspended until then, with the ticket', () => {
    expect(signInRestriction(lambda('DefineAuthChallenge', `ACCOUNT_SUSPENDED:${UNTIL};ticket=${TICKET}`))).toEqual({
      state: 'SUSPENDED',
      until: UNTIL,
      ticket: TICKET,
      subject: 'account',
      source: 'sign-in',
    });
  });

  it('no ticket (the backend could not sign one): the restriction without one', () => {
    expect(signInRestriction(lambda('PreTokenGeneration', 'ACCOUNT_BANNED'))).toEqual({
      state: 'BANNED',
      subject: 'account',
      source: 'sign-in',
    });
    expect(signInRestriction(lambda('PreTokenGeneration', `ACCOUNT_SUSPENDED:${UNTIL}`))).toMatchObject({ until: UNTIL });
    expect(signInRestriction(lambda('PreTokenGeneration', 'ACCOUNT_SUSPENDED'))).not.toHaveProperty('until');
  });

  it('a malformed ticket is ignored; other refusals and an account being deleted are not restrictions', () => {
    expect(signInRestriction(lambda('PreTokenGeneration', 'ACCOUNT_BANNED;ticket=nodot'))).not.toHaveProperty('ticket');
    expect(signInRestriction(lambda('PreTokenGeneration', 'ACCOUNT_DELETING'))).toBeNull();
    expect(signInRestriction(lambda('PreTokenGeneration', 'ACCOUNT_NOT_FOUND'))).toBeNull();
    expect(signInRestriction(new Error('Incorrect username or password.'))).toBeNull();
    expect(signInRestriction(undefined)).toBeNull();
  });

  it('the existing code and `until` parsing still works with the ticket appended', () => {
    expect(signInRefusalMessage(lambda('PreTokenGeneration', `ACCOUNT_BANNED;ticket=${TICKET}`))).toBe(SIGN_IN_REFUSAL_COPY.banned);
    expect(signInRefusalMessage(lambda('PreTokenGeneration', `ACCOUNT_SUSPENDED:${UNTIL};ticket=${TICKET}`))).toBe(
      SIGN_IN_REFUSAL_COPY.suspendedUntil(new Date(UNTIL).toLocaleDateString())
    );
  });
});

describe('the sign-in form opens the restricted screen', () => {
  const auth = { requestOtp: vi.fn(), confirmLogin: vi.fn(), loginWithPasskey: vi.fn(), logout: vi.fn() };

  beforeEach(() => {
    useAppStore.setState({ isAuthenticated: false, currentUser: null });
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
    auth.requestOtp.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE' } });
    auth.logout.mockResolvedValue(undefined);
  });

  async function enterCode(refusal: Error) {
    auth.confirmLogin.mockRejectedValue(refusal);
    render(
      <MemoryRouter initialEntries={['/login']}>
        <ToastProvider>
          <Login />
        </ToastProvider>
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: '+919876548886' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Sign in$/ })));
    fireEvent.change(screen.getByLabelText('Code or password'), { target: { value: '123456' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /verify|sign in/i })));
  }

  it('a correct code refused as banned, with a ticket: the restricted screen reads the appeal standing', async () => {
    const status = vi.spyOn(AppealsApi, 'status').mockResolvedValue({ state: 'BANNED', canAppeal: true, openAppeal: false } as never);
    await enterCode(lambda('PreTokenGeneration', `ACCOUNT_BANNED;ticket=${TICKET}`));
    expect(screen.getByRole('heading', { name: ACCOUNT_RESTRICTED_COPY.bannedTitle })).toBeTruthy();
    expect(status).toHaveBeenCalledWith(TICKET);
    expect(screen.getByRole('button', { name: ACCOUNT_RESTRICTED_COPY.sendAppeal })).toBeTruthy();
  });

  it('without a ticket: "Verify your number again" brings the sign-in form back', async () => {
    const status = vi.spyOn(AppealsApi, 'status');
    await enterCode(lambda('PreTokenGeneration', `ACCOUNT_SUSPENDED:${UNTIL}`));
    expect(screen.getByRole('heading', { name: ACCOUNT_RESTRICTED_COPY.suspendedTitle })).toBeTruthy();
    expect(status).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: ACCOUNT_RESTRICTED_COPY.verifyNumberAgain })));
    expect(screen.getByLabelText('Phone number, without the country code')).toBeTruthy();
  });
});

// ── RegisterPhone ────────────────────────────────────────────────────────────────────────────────

describe('the RegisterPhone refusal (403, with appealTicket and subjectKind)', () => {
  const b64url = (s: string) => btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  /** A ticket shaped like Identity's (`<base64url JSON>.<mac>`), naming `subject`: the app must not read it. */
  const ticket = (subject: string) => `${b64url(JSON.stringify({ v: 1, p: 'appeal', s: subject, e: 1 }))}.bWFj`;
  const LEDGER_TICKET = ticket(`ledger:${'f'.repeat(64)}`);
  const USER_TICKET = ticket('9b2f6c1e-1111-4222-8333-444455556666');
  const sdkError = (body: Record<string, unknown>) =>
    Object.assign(new Error('UnknownError'), { $metadata: { httpStatusCode: 403 }, error: 'Restricted', ...body });

  it('maps subjectKind (AppealSubjectKind) to the screen', () => {
    expect(subjectFromKind('USER')).toBe('account');
    expect(subjectFromKind('LEDGER')).toBe('ledger');
    expect(subjectFromKind(undefined)).toBeNull();
    expect(subjectFromKind('ledger')).toBeNull();
  });

  it('reads subjectKind from the SDK exception and the shared ApiError alike', () => {
    const t = USER_TICKET;
    const expected = { state: 'BANNED', ticket: t, subject: 'ledger', source: 'registration' };
    const body = { code: 'ACCOUNT_BANNED', appealTicket: t, subjectKind: 'LEDGER' };
    expect(registrationRestriction(sdkError(body))).toEqual(expected);
    expect(registrationRestriction(new ApiError('Restricted', 403, 'ACCOUNT_BANNED', sdkError(body)))).toEqual(expected);
    expect(
      registrationRestriction(sdkError({ code: 'ACCOUNT_SUSPENDED', until: UNTIL, appealTicket: LEDGER_TICKET, subjectKind: 'USER' }))
    ).toMatchObject({ state: 'SUSPENDED', until: UNTIL, subject: 'account' });
  });

  it('decides from subjectKind only, never from what the ticket seems to say', () => {
    // The ticket's payload names a ledger subject; subjectKind (and only it) decides.
    expect(registrationRestriction(sdkError({ code: 'ACCOUNT_BANNED', appealTicket: LEDGER_TICKET, subjectKind: 'USER' }))?.subject).toBe(
      'account'
    );
    expect(registrationRestriction(sdkError({ code: 'ACCOUNT_BANNED', appealTicket: USER_TICKET, subjectKind: 'LEDGER' }))?.subject).toBe(
      'ledger'
    );
    // LEDGER without a ticket (none could be signed) is still the ledger screen.
    expect(registrationRestriction(sdkError({ code: 'ACCOUNT_BANNED', subjectKind: 'LEDGER' }))).toEqual({
      state: 'BANNED',
      subject: 'ledger',
      source: 'registration',
    });
  });

  it('an older backend (no subjectKind) means an account, even for a ledger-looking ticket', () => {
    expect(registrationRestriction(sdkError({ code: 'ACCOUNT_BANNED', appealTicket: LEDGER_TICKET }))).toEqual({
      state: 'BANNED',
      ticket: LEDGER_TICKET,
      subject: 'account',
      source: 'registration',
    });
  });

  it('is not a session refusal (no signOut), and other 403s are not restrictions', () => {
    expect(accountRestrictedRefusal(sdkError({ code: 'ACCOUNT_BANNED', appealTicket: USER_TICKET, subjectKind: 'USER' }))).toBeNull();
    expect(registrationRestriction(sdkError({ code: 'FORBIDDEN' }))).toBeNull();
    expect(
      registrationRestriction(Object.assign(sdkError({ code: 'ACCOUNT_BANNED' }), { $metadata: { httpStatusCode: 409 } }))
    ).toBeNull();
  });
});

// ── Mid-session ──────────────────────────────────────────────────────────────────────────────────

describe('a session refused mid-way: REST 403 signOut (any member route, through the SDK)', () => {
  const fetchMock = vi.fn();
  const answer = (status: number, body: unknown) =>
    fetchMock.mockImplementationOnce(
      async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    );

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    mocks.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => 'e30.e30.sig' } } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['Identity', () => IdentityApi.listMyInvites()],
    ['State', () => sdkClient.getState({ userId: USER })],
  ])('%s: 403 ACCOUNT_SUSPENDED signOut: true is reported with `until`', async (_service, call) => {
    const seen = vi.fn();
    const off = onAccountRestricted(seen);
    answer(403, { error: 'Your account is suspended.', code: 'ACCOUNT_SUSPENDED', signOut: true, until: UNTIL });
    await expect(call()).rejects.toBeTruthy();
    expect(seen).toHaveBeenCalledWith({ state: 'SUSPENDED', until: UNTIL });
    off();
  });

  it('403 ACCOUNT_BANNED signOut: true is reported; without signOut it is not', async () => {
    const seen = vi.fn();
    const off = onAccountRestricted(seen);
    answer(403, { error: 'Your account is banned.', code: 'ACCOUNT_BANNED', signOut: true });
    await expect(IdentityApi.listMyInvites()).rejects.toBeTruthy();
    expect(seen).toHaveBeenLastCalledWith({ state: 'BANNED' });
    answer(403, { error: 'Restricted', code: 'ACCOUNT_BANNED', appealTicket: TICKET });
    await expect(IdentityApi.listMyInvites()).rejects.toBeTruthy();
    expect(seen).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('a session refused mid-way: AppSync errorInfo.reason', () => {
  const info = { reason: 'ACCOUNT_SUSPENDED', signOut: true, until: UNTIL };

  it('reads GraphQLOperationError, Amplify\u2019s {errors} rejection and a failed subscription\u2019s text', () => {
    expect(accountRestrictedRefusal(new GraphQLOperationError('Unauthorized', 'Unauthorized', info))).toEqual({
      state: 'SUSPENDED',
      until: UNTIL,
    });
    expect(
      accountRestrictedRefusal({ errors: [{ errorType: 'Unauthorized', errorInfo: { reason: 'ACCOUNT_BANNED', signOut: true } }] })
    ).toEqual({ state: 'BANNED' });
    expect(
      accountRestrictedRefusal({
        errors: [
          {
            message: `Connection failed: ${JSON.stringify({ errors: [{ errorType: 'Unauthorized', errorInfo: { reason: 'ACCOUNT_BANNED', signOut: true } }] })}`,
          },
        ],
      })
    ).toEqual({ state: 'BANNED' });
    expect(accountRestrictedRefusal(new GraphQLOperationError('x', 'Unauthorized', { reason: 'SIGNED_OUT' }))).toBeNull();
  });

  it('a Chat call or subscription (reportIfSessionEnded) and the other AppSync clients (reportingRestriction) report it', () => {
    const seen = vi.fn();
    const off = onAccountRestricted(seen);
    expect(reportIfSessionEnded(new GraphQLOperationError('Unauthorized', 'Unauthorized', info))).toBe(true);
    const err = toGraphQLError({ errors: [{ message: 'Unauthorized', errorType: 'Unauthorized', errorInfo: info }] }, 'x');
    expect(reportingRestriction(err)).toBe(err);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenLastCalledWith({ state: 'SUSPENDED', until: UNTIL });
    off();
  });

  it('the onNotification subscription failing with the refusal reports it', async () => {
    const actual = await vi.importActual<typeof import('../api/notifications')>('../api/notifications');
    appsync.queries = [];
    appsync.handlers = [];
    const seen = vi.fn();
    const off = onAccountRestricted(seen);
    const unsubscribe = actual.NotificationsApi.subscribe(USER, () => undefined);
    appsync.handlers[0].error({ errors: [{ message: 'Unauthorized', errorType: 'Unauthorized', errorInfo: info }] });
    expect(seen).toHaveBeenCalledWith({ state: 'SUSPENDED', until: UNTIL });
    unsubscribe();
    off();
  });
});

describe('the ACCOUNT_RESTRICTED notification', () => {
  const restricted = (over: Record<string, unknown> = {}) => ({
    id: `account-restricted:${USER}:1`,
    userId: USER,
    kind: 'ACCOUNT_RESTRICTED',
    title: 'Signed out',
    body: 'Your account has been suspended.',
    state: 'SUSPENDED',
    until: UNTIL,
    createdAt: 1,
    ...over,
  });

  it('maps to a restriction (state and until), falling back to the body when the schema has no state', () => {
    expect(notificationEffect(restricted()).accountRestricted).toEqual({ state: 'SUSPENDED', until: UNTIL });
    expect(notificationEffect(restricted({ state: 'BANNED', until: null, body: 'Your account has been banned.' })).accountRestricted).toEqual({
      state: 'BANNED',
    });
    expect(notificationEffect(restricted({ state: undefined, until: undefined, body: 'Your account has been banned.' })).accountRestricted).toEqual({
      state: 'BANNED',
    });
    expect(notificationEffect(restricted()).toast).toBeUndefined();
  });

  it('selects state and until, and falls back without them when the schema lacks them', async () => {
    const actual = await vi.importActual<typeof import('../api/notifications')>('../api/notifications');
    appsync.queries = [];
    appsync.handlers = [];
    const unsubscribe = actual.NotificationsApi.subscribe(USER, () => undefined);
    expect(appsync.queries[0]).toMatch(/deviceId\s+state\s+until\s+createdAt/);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    appsync.handlers[0].error({
      errors: [{ message: "Validation error of type FieldUndefined: Field 'state' in type 'Notification' is undefined" }],
    });
    expect(appsync.queries[1]).toMatch(/deviceId\s+createdAt/);
    expect(appsync.queries[1]).not.toMatch(/\bstate\b|\buntil\b/);
    // Older still: no deviceId either.
    appsync.handlers[1].error({
      errors: [{ message: "Validation error of type FieldUndefined: Field 'deviceId' in type 'Notification' is undefined" }],
    });
    expect(appsync.queries[2]).toMatch(/matchId\s+createdAt/);
    unsubscribe();
  });
});

describe('the app signs out, keeping its message keys, and shows the restricted screen', () => {
  const auth = { logout: vi.fn(), checkSession: vi.fn() };
  let location: { pathname: string; state: unknown } = { pathname: '', state: null };
  function LocationProbe() {
    const l = useLocation();
    location = { pathname: l.pathname, state: l.state };
    return null;
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={['/app']}>
      <ToastProvider>
        <LocationProbe />
        {children}
      </ToastProvider>
    </MemoryRouter>
  );
  const flush = () =>
    act(async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });

  beforeEach(() => {
    resetSessionEndedForTests();
    sessionStorage.clear();
    location = { pathname: '', state: null };
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
    auth.logout.mockReset().mockResolvedValue(undefined);
    auth.checkSession.mockReset().mockResolvedValue('valid');
    useAppStore.setState({ isAuthenticated: true, currentUser: { id: USER } as never });
  });

  function expectRestrictedSignOut(expected: Record<string, unknown>) {
    expect(auth.logout).toHaveBeenCalledTimes(1);
    // The member's own sign-out: the history key is secured (dropped only under the flag rule) and the
    // device key stays; never keysAlreadyGone / removeDeviceKeys.
    expect(auth.logout).toHaveBeenCalledWith({ userId: USER });
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(location.pathname).toBe('/login');
    expect(restrictionFromLocationState(location.state)).toEqual({ ...expected, subject: 'account', source: 'session' });
    expect(peekSignedOutNotice()).toBeNull();
  }

  it('the ACCOUNT_RESTRICTED notification', async () => {
    renderHook(
      () => {
        useSessionEnded(USER);
        useAppNotifications(USER, () => undefined);
      },
      { wrapper }
    );
    await flush();
    await act(async () =>
      notifications.emit?.({
        id: `account-restricted:${USER}:1`,
        userId: USER,
        kind: 'ACCOUNT_RESTRICTED',
        title: 'Signed out',
        body: 'Your account has been banned.',
        state: 'BANNED',
        createdAt: 1,
      })
    );
    await flush();
    expectRestrictedSignOut({ state: 'BANNED' });
  });

  it('a notification for another member is ignored', async () => {
    renderHook(
      () => {
        useSessionEnded(USER);
        useAppNotifications(USER, () => undefined);
      },
      { wrapper }
    );
    await flush();
    await act(async () =>
      notifications.emit?.({ id: 'x', userId: 'someone-else', kind: 'ACCOUNT_RESTRICTED', title: '', body: '', state: 'BANNED', createdAt: 1 })
    );
    await flush();
    expect(auth.logout).not.toHaveBeenCalled();
  });

  it('a REST or AppSync refusal (reported app-wide), once even when several calls meet it', async () => {
    renderHook(() => useSessionEnded(USER), { wrapper });
    await flush();
    await act(async () => {
      reportAccountRestricted({ state: 'SUSPENDED', until: UNTIL });
      reportIfSessionEnded(new GraphQLOperationError('Unauthorized', 'Unauthorized', { reason: 'ACCOUNT_SUSPENDED', signOut: true, until: UNTIL }));
    });
    await flush();
    expectRestrictedSignOut({ state: 'SUSPENDED', until: UNTIL });
  });
});
