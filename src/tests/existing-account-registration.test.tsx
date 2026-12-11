// @vitest-environment jsdom
/**
 * Registration with a number that already has an account (lib/existing-account.ts,
 * components/auth/RedeemInvite.tsx). After a valid code, Identity RegisterPhone answers EXISTING_ACCOUNT
 * with a single-use sign-in ticket: the member is signed in with it (no second code) and told "welcome
 * back", unfinished or set up, and that the invite was not used. ACCOUNT_UNAVAILABLE (being deleted) and
 * a refused sign-in (suspended / banned) say so instead of the old dead end "Invalid registration state."
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../api/sdk-client', () => ({ sdkClient: {} }));
// Web sign-up is off (config/signup.config.ts); the flow it hides is still maintained and tested.
vi.mock('../config/signup.config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/signup.config')>()),
  WEB_SIGNUP_ENABLED: true,
}));

import { ToastProvider } from '../components/common/Toast';
import { RedeemInvite } from '../components/auth/RedeemInvite';
import * as cognitoMod from '../lib/cognito-auth';
import { IdentityApi } from '../api/identity';
import { StateApi } from '../api/state';
import { useAppStore } from '../store/app-store';
import {
  EXISTING_ACCOUNT_COPY,
  accountUnavailableMessage,
  formatRetryTime,
  registrationOutcome,
  signInRefusalMessage,
} from '../lib/existing-account';

/** Intl puts a narrow no-break space before AM/PM; compare with plain spaces. */
const plain = (s: string) => s.replace(/\s/g, ' ');

const PHONE = '+918130928886';
const auth = { signInWithTicket: vi.fn() };

describe('registrationOutcome', () => {
  it('reads EXISTING_ACCOUNT with its username and ticket', () => {
    expect(
      registrationOutcome({ userId: 'u1', status: 'EXISTING_ACCOUNT', signInUsername: 'oh_abc', signInTicket: 't'.repeat(43) })
    ).toEqual({ kind: 'existing', username: 'oh_abc', ticket: 't'.repeat(43) });
  });

  it('reads ACCOUNT_UNAVAILABLE', () => {
    expect(registrationOutcome({ userId: 'u1', status: 'ACCOUNT_UNAVAILABLE' })).toEqual({ kind: 'unavailable' });
  });

  it('reads retryAfter (epoch seconds) when the server sends one, and ignores anything unusable', () => {
    expect(registrationOutcome({ userId: 'u1', status: 'ACCOUNT_UNAVAILABLE', retryAfter: 1_784_000_000 })).toEqual({
      kind: 'unavailable',
      retryAfter: 1_784_000_000,
    });
    expect(registrationOutcome({ userId: 'u1', status: 'ACCOUNT_UNAVAILABLE', retryAfter: '1784000000' })).toEqual({
      kind: 'unavailable',
      retryAfter: 1_784_000_000,
    });
    for (const retryAfter of [null, '', 'soon', 0, -5, Number.NaN]) {
      expect(registrationOutcome({ userId: 'u1', status: 'ACCOUNT_UNAVAILABLE', retryAfter })).toEqual({ kind: 'unavailable' });
    }
  });

  it('treats ONBOARDING, or EXISTING_ACCOUNT missing the sign-in fields, as a created account', () => {
    expect(registrationOutcome({ userId: 'u1', status: 'ONBOARDING' })).toEqual({ kind: 'created' });
    expect(registrationOutcome({ userId: 'u1', status: 'EXISTING_ACCOUNT', signInUsername: 'oh_abc' })).toEqual({ kind: 'created' });
    expect(registrationOutcome(undefined)).toEqual({ kind: 'created' });
  });
});

describe('when a number on an account being deleted frees up', () => {
  // A fixed local clock: 14 July 2026, 6:00 PM in whatever time zone the tests run in.
  const now = new Date(2026, 6, 14, 18, 0, 0);
  const secs = (d: Date) => d.getTime() / 1000;

  it('says the short time if it is today', () => {
    expect(plain(formatRetryTime(new Date(2026, 6, 14, 21, 45), now, 'en-US'))).toBe('9:45 PM');
  });

  it('says "tomorrow at" if it is tomorrow', () => {
    expect(plain(formatRetryTime(new Date(2026, 6, 15, 1, 5), now, 'en-US'))).toBe('tomorrow at 1:05 AM');
  });

  it('says the short date and time if it is later', () => {
    expect(plain(formatRetryTime(new Date(2026, 6, 17, 9, 30), now, 'en-US'))).toBe('7/17/26, 9:30 AM');
  });

  it('crosses month and year ends for "tomorrow"', () => {
    const newYearsEve = new Date(2026, 11, 31, 23, 0);
    expect(plain(formatRetryTime(new Date(2027, 0, 1, 0, 30), newYearsEve, 'en-US'))).toBe('tomorrow at 12:30 AM');
  });

  it('follows the locale', () => {
    expect(plain(formatRetryTime(new Date(2026, 6, 14, 21, 45), now, 'en-GB'))).toBe('21:45');
  });

  it('builds the full message, or keeps the existing one without a time or once it has passed', () => {
    expect(plain(accountUnavailableMessage(secs(new Date(2026, 6, 15, 1, 5)), now, 'en-US'))).toBe(
      'This number belongs to an account that\u2019s being deleted. You can create a new account with it after tomorrow at 1:05 AM.'
    );
    expect(accountUnavailableMessage(undefined, now)).toBe(EXISTING_ACCOUNT_COPY.unavailable);
    expect(accountUnavailableMessage(secs(new Date(2026, 6, 14, 17, 59)), now)).toBe(EXISTING_ACCOUNT_COPY.unavailable);
    expect(accountUnavailableMessage(secs(now), now)).toBe(EXISTING_ACCOUNT_COPY.unavailable);
  });
});

describe('signInRefusalMessage', () => {
  it('words a ban and a suspension (with and without an end date)', () => {
    expect(signInRefusalMessage(new Error('PreTokenGeneration failed with error ACCOUNT_BANNED.'))).toBe(
      'This account can\u2019t be used on OneHook.'
    );
    const until = Date.UTC(2027, 0, 15);
    expect(signInRefusalMessage(new Error(`ACCOUNT_SUSPENDED:${until}`))).toBe(
      `This account is paused until ${new Date(until).toLocaleDateString()}.`
    );
    expect(signInRefusalMessage('ACCOUNT_SUSPENDED')).toBe('This account is paused for now.');
  });

  it('is null for any other error', () => {
    expect(signInRefusalMessage(new Error('Incorrect username or password.'))).toBeNull();
    expect(signInRefusalMessage(undefined)).toBeNull();
  });
});

describe('RedeemInvite with a number that already has an account', () => {
  beforeAll(() => {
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
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ isAuthenticated: false });
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
    vi.spyOn(IdentityApi, 'validateInvite').mockResolvedValue({} as never);
    vi.spyOn(IdentityApi, 'requestPhoneOtp').mockResolvedValue({} as never);
    auth.signInWithTicket.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** Renders /redeem and walks invite → phone → code, then submits the code. */
  async function submitCode() {
    render(
      <MemoryRouter initialEntries={['/redeem']}>
        <ToastProvider>
          <Routes>
            <Route path="/redeem" element={<RedeemInvite />} />
            <Route path="/auth/setup" element={<p>setup screen</p>} />
            <Route path="/login" element={<p>login screen</p>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText(/invite code/i), { target: { value: 'OHK-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
    fireEvent.change(await screen.findByLabelText(/phone number/i), { target: { value: PHONE } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Code' }));
    fireEvent.change(await screen.findByLabelText(/verification code/i), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
  }

  const existing = { userId: 'u1', status: 'EXISTING_ACCOUNT', signInUsername: 'oh_abc', signInTicket: 'T'.repeat(43) };

  it('signs an unfinished account in with the ticket, says welcome back, then continues to setup', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue(existing as never);
    const getState = vi.spyOn(StateApi, 'getUserState').mockResolvedValue({ state: 'ONBOARDING' } as never);
    await submitCode();

    expect(await screen.findByText(EXISTING_ACCOUNT_COPY.title)).toBeTruthy();
    expect(auth.signInWithTicket).toHaveBeenCalledWith('oh_abc', 'T'.repeat(43));
    expect(getState).toHaveBeenCalledWith('u1');
    expect(screen.getByText(EXISTING_ACCOUNT_COPY.unfinished)).toBeTruthy();
    expect(screen.getByTestId('invite-kept').textContent).toBe(EXISTING_ACCOUNT_COPY.inviteKept);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(screen.queryByRole('button', { name: /already a member/i })).toBeNull();
    expect(useAppStore.getState().isAuthenticated).toBe(false);

    const next = screen.getByRole('button', { name: 'Continue' });
    expect(next.getAttribute('data-track-value')).toBe('verify_sign_in_otp');
    fireEvent.click(next);
    expect(await screen.findByText('setup screen')).toBeTruthy();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('tells a set-up account it is signed in', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue(existing as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue({ state: 'ACTIVE' } as never);
    await submitCode();
    expect(await screen.findByText(EXISTING_ACCOUNT_COPY.setUp)).toBeTruthy();
  });

  it('says the number cannot be used while its account is being deleted, without signing in', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({ userId: 'u1', status: 'ACCOUNT_UNAVAILABLE' } as never);
    await submitCode();
    expect(await screen.findByText(EXISTING_ACCOUNT_COPY.unavailable)).toBeTruthy();
    expect(auth.signInWithTicket).not.toHaveBeenCalled();
  });

  it('says when the number can be used again if the server sends retryAfter', async () => {
    const now = new Date(2026, 6, 14, 18, 0, 0);
    const at = new Date(2026, 6, 14, 21, 45);
    try {
      vi.spyOn(IdentityApi, 'registerPhone').mockImplementation(async () => {
        // Fix the clock from the answer on (earlier toasts keep real, distinct timestamps).
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now);
        return { userId: 'u1', status: 'ACCOUNT_UNAVAILABLE', retryAfter: at.getTime() / 1000 } as never;
      });
      await submitCode();
      const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(at);
      expect(await screen.findByText(EXISTING_ACCOUNT_COPY.unavailableUntil(time))).toBeTruthy();
      expect(auth.signInWithTicket).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the existing message when retryAfter is already past', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({
      userId: 'u1',
      status: 'ACCOUNT_UNAVAILABLE',
      retryAfter: Math.floor(Date.now() / 1000) - 60,
    } as never);
    await submitCode();
    expect(await screen.findByText(EXISTING_ACCOUNT_COPY.unavailable)).toBeTruthy();
  });

  it('shows a refused sign-in (suspended) and offers the sign-in screen', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue(existing as never);
    auth.signInWithTicket.mockRejectedValue(new Error('PreTokenGeneration failed with error ACCOUNT_SUSPENDED.'));
    await submitCode();
    expect(await screen.findByText('This account is paused for now.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with your number' }));
    expect(await screen.findByText('login screen')).toBeTruthy();
  });

  it('falls back to the generic message when the ticket sign-in fails for another reason', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue(existing as never);
    auth.signInWithTicket.mockRejectedValue(new Error('network'));
    await submitCode();
    await waitFor(() => expect(screen.getByText(EXISTING_ACCOUNT_COPY.signInFailed)).toBeTruthy());
  });

  it('still sends a new account to sign in', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({ userId: 'u1', status: 'ONBOARDING' } as never);
    await submitCode();
    expect(await screen.findByText('login screen')).toBeTruthy();
    expect(auth.signInWithTicket).not.toHaveBeenCalled();
  });
});
