// @vitest-environment jsdom
/**
 * "Sign out of all other devices" (components/profile/SignOutOthersCard.tsx, api/sessions.ts):
 * `POST /chat/sessions/sign-out-others` through the SDK (SignOutOtherSessions); this browser stays signed in.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ fetchAuthSession: vi.fn() }));
vi.mock('aws-amplify/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('aws-amplify/auth')>()),
  fetchAuthSession: mocks.fetchAuthSession,
}));

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from '../components/common/Toast';
import { SessionsApi } from '../api/sessions';
import { ApiError } from '../lib/api-client';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';
import { onAccountChanged } from '../lib/account-events';
import {
  SIGN_OUT_OTHERS_COPY,
  SignOutOthersCard,
  signOutOthersErrorMessage,
  signOutOthersResultMessage,
} from '../components/profile/SignOutOthersCard';

beforeAll(() => {
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  }
});

const fetchMock = vi.fn();
/** An unsigned JWT whose `sub` is u1 (the SDK's auth middleware reads it for X-User-Id). */
const ID_TOKEN = `e30.${btoa(JSON.stringify({ sub: 'u1' })).replace(/=+$/, '')}.sig`;
const logout = vi.fn();

function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce(
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  mocks.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => ID_TOKEN } } });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({ logout } as never);
  useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1' } as unknown as UserProfile });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SessionsApi.signOutOthers', () => {
  it('POSTs /chat/sessions/sign-out-others with the SDK auth headers and reads {"revoked": n}', async () => {
    answer(200, { revoked: 3 });
    // An older backend without signedOutDevices: the session count stands in for it.
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 3, devices: 3 });
    const request = fetchMock.mock.calls[0][0] as Request;
    expect(new URL(request.url).pathname).toBe('/chat/sessions/sign-out-others');
    expect(request.method).toBe('POST');
    expect(request.headers.get('Authorization')).toBe(`Bearer ${ID_TOKEN}`);
    expect(request.headers.get('X-User-Id')).toBe('u1');
  });

  it('reads revoked defensively (missing or negative counts are 0)', async () => {
    answer(200, {});
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 0, devices: 0 });
    answer(200, { revoked: -1 });
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 0, devices: 0 });
  });

  it('reads signedOutDevices: the number of other devices signed out, apart from the session count', async () => {
    answer(200, { revoked: 4, signedOutDevices: 2 });
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 4, devices: 2 });
  });

  it('throws ApiError with status and code (409 SESSION_TRACKING_OFF)', async () => {
    answer(409, { error: 'Session tracking is off.', code: 'SESSION_TRACKING_OFF' });
    const err = await SessionsApi.signOutOthers().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'SESSION_TRACKING_OFF', message: 'Session tracking is off.' });
  });
});

describe('the messages', () => {
  it('says how many other devices were signed out', () => {
    expect(signOutOthersResultMessage(1)).toBe('Signed out of 1 other device.');
    expect(signOutOthersResultMessage(4)).toBe('Signed out of 4 other devices.');
    expect(signOutOthersResultMessage(0)).toBe('No other devices were signed in.');
  });

  it('409 SESSION_TRACKING_OFF: not available yet; anything else: the server\u2019s message', () => {
    expect(signOutOthersErrorMessage(new ApiError('x', 409, 'SESSION_TRACKING_OFF'))).toBe(
      'Signing out other devices isn\u2019t available yet.'
    );
    expect(signOutOthersErrorMessage(new ApiError('Too many requests. Try again soon.', 429, 'RATE_LIMITED'))).toBe(
      'Too many requests. Try again soon.'
    );
    // An SDK-style exception: the text is in `error`.
    expect(signOutOthersErrorMessage({ $metadata: { httpStatusCode: 500 }, error: 'Server error.', message: 'UnknownError' })).toBe(
      'Server error.'
    );
  });
});

describe('SignOutOthersCard', () => {
  const renderCard = () =>
    render(
      <ToastProvider>
        <SignOutOthersCard />
      </ToastProvider>
    );
  const open = () => fireEvent.click(screen.getByRole('button', { name: SIGN_OUT_OTHERS_COPY.button }));
  const confirm = () => act(async () => fireEvent.click(screen.getByRole('button', { name: SIGN_OUT_OTHERS_COPY.confirm })));

  it('the button and the dialog carry the catalog ids and actions', () => {
    renderCard();
    const button = screen.getByRole('button', { name: 'Sign out of all other devices' });
    expect(uiInteractionFromTarget(button)).toEqual({ elementId: 'settings.sign_out_others', action: 'tap' });
    open();
    expect(screen.getByRole('heading', { name: 'Sign out of all other devices?' })).toBeTruthy();
    expect(screen.getByText(SIGN_OUT_OTHERS_COPY.message)).toBeTruthy();
    expect(SIGN_OUT_OTHERS_COPY.message).toBe(
      'They stop using your account now and keep their message keys, so signing in on them again brings your messages back right away. Use Remove all other devices if one of them is lost or not yours.'
    );
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: SIGN_OUT_OTHERS_COPY.confirm }))).toEqual({
      elementId: 'settings.sign_out_others_confirm',
      action: 'submit',
    });
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: 'Cancel' }))).toEqual({
      elementId: 'settings.sign_out_others_confirm',
      action: 'dismiss',
    });
  });

  it('Cancel sends nothing', () => {
    renderCard();
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('200 {"revoked": 2}: says so, refreshes the device list, and this browser stays signed in', async () => {
    const changes: string[] = [];
    const off = onAccountChanged((c) => changes.push(c));
    answer(200, { revoked: 2 });
    renderCard();
    open();
    await confirm();
    expect(await screen.findByText('Signed out of 2 other devices.')).toBeTruthy();
    expect(changes).toEqual(['devices']);
    expect(logout).not.toHaveBeenCalled();
    expect(useAppStore.getState().currentUser).toBeTruthy();
    off();
  });

  it('200 {"revoked": 4, "signedOutDevices": 2}: says how many devices were signed out', async () => {
    answer(200, { revoked: 4, signedOutDevices: 2 });
    renderCard();
    open();
    await confirm();
    expect(await screen.findByText('Signed out of 2 other devices.')).toBeTruthy();
  });

  it('200 {"revoked": 0}: no other devices were signed in', async () => {
    answer(200, { revoked: 0 });
    renderCard();
    open();
    await confirm();
    expect(await screen.findByText('No other devices were signed in.')).toBeTruthy();
  });

  it('409 SESSION_TRACKING_OFF: not available yet', async () => {
    answer(409, { error: 'Session tracking is off.', code: 'SESSION_TRACKING_OFF' });
    renderCard();
    open();
    await confirm();
    expect(await screen.findByText('Signing out other devices isn\u2019t available yet.')).toBeTruthy();
    expect(logout).not.toHaveBeenCalled();
  });

  it('another error: the server\u2019s message', async () => {
    // A 5xx is retried by the SDK (standard retry strategy), so every attempt answers 500.
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'Something went wrong on our side.', code: 'INTERNAL' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    renderCard();
    open();
    await confirm();
    expect(await screen.findByText('Something went wrong on our side.', undefined, { timeout: 5000 })).toBeTruthy();
  });
});
