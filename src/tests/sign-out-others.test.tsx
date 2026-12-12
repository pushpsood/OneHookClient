// @vitest-environment jsdom
/**
 * "Sign out of all other devices" (components/profile/SignOutOthersCard.tsx, api/sessions.ts):
 * `POST /chat/sessions/sign-out-others`, authenticated like the SDK; this browser stays signed in.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from '../components/common/Toast';
import * as sdkClientMod from '../api/sdk-client';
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
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(sdkClientMod, 'authorizationHeaders').mockResolvedValue({
    Authorization: 'Bearer id-token',
    'X-User-Id': 'u1',
  });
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
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 3 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/chat\/sessions\/sign-out-others$/);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer id-token', 'X-User-Id': 'u1' });
  });

  it('reads revoked defensively (missing or odd values are 0, numeric strings count)', async () => {
    answer(200, {});
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 0 });
    answer(200, { revoked: '2' });
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 2 });
    answer(200, { revoked: -1 });
    await expect(SessionsApi.signOutOthers()).resolves.toEqual({ revoked: 0 });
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
  const confirm = () => act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign out others' })));

  it('the button and the dialog carry the catalog ids and actions', () => {
    renderCard();
    const button = screen.getByRole('button', { name: 'Sign out of all other devices' });
    expect(uiInteractionFromTarget(button)).toEqual({ elementId: 'settings.sign_out_others', action: 'tap' });
    open();
    expect(screen.getByRole('heading', { name: 'Sign out of all other devices?' })).toBeTruthy();
    expect(screen.getByText('You\u2019ll stay signed in here.')).toBeTruthy();
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: 'Sign out others' }))).toEqual({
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
    answer(500, { error: 'Something went wrong on our side.', code: 'INTERNAL' });
    renderCard();
    open();
    await confirm();
    expect(await screen.findByText('Something went wrong on our side.')).toBeTruthy();
  });
});
