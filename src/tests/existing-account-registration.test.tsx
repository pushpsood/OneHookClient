// @vitest-environment jsdom
/**
 * Registration with a number that already has an account (lib/existing-account.ts,
 * components/auth/RedeemInvite.tsx). After a valid code, Identity RegisterPhone answers EXISTING_ACCOUNT
 * with a single-use sign-in ticket: the member is signed in with it (no second code) and told "welcome
 * back", unfinished or set up, and that the invite was not used. ACCOUNT_UNAVAILABLE (being deleted) says
 * so instead of the old dead end "Invalid registration state."; a refused sign-in (suspended / banned) and
 * RegisterPhone's 403 ACCOUNT_BANNED / ACCOUNT_SUSPENDED (an account, or a ban-ledger number) open the
 * restricted screen with the appeal ticket (lib/account-restricted.ts).
 * ACCOUNT_UNAVAILABLE never shows a time (a time shown only without a hold would reveal the hold) and
 * leaves the code step. A new account (ONBOARDING) with a ticket is signed in without a second code. The
 * 409s after the code (REGISTRATION_*, NUMBER_NOT_RELEASED) and INVITE_PHONE_MISMATCH have their own
 * messages; REGISTRATION_IN_PROGRESS (a simultaneous registration won) offers "Sign in" instead of another
 * try. ValidateInvite's `phoneBound` is shown. The restricted screen's variant comes from `subjectKind`,
 * never from the ticket.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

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
import { REGISTRATION_REFUSAL_COPY, registrationRefusalReason } from '../lib/registration-code';
import { restrictionFromLocationState } from '../lib/account-restricted';
import { PHONE_BOUND_INVITE_NOTE, inviteUnavailableCopy, inviteUnavailableReason } from '../lib/invitation';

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

  it('ignores any retryAt an older backend sends: no time is ever kept', () => {
    for (const retryAt of [1_784_000_000, '1784000000', null, 0]) {
      expect(registrationOutcome({ userId: 'u1', status: 'ACCOUNT_UNAVAILABLE', retryAt })).toEqual({ kind: 'unavailable' });
    }
  });

  it('treats ONBOARDING, or EXISTING_ACCOUNT missing the sign-in fields, as a created account', () => {
    expect(registrationOutcome({ userId: 'u1', status: 'ONBOARDING' })).toEqual({ kind: 'created' });
    expect(registrationOutcome({ userId: 'u1', status: 'EXISTING_ACCOUNT', signInUsername: 'oh_abc' })).toEqual({ kind: 'created' });
    expect(registrationOutcome(undefined)).toEqual({ kind: 'created' });
  });

  it('reads the sign-in ticket of a new account (ONBOARDING)', () => {
    expect(
      registrationOutcome({ userId: 'u1', status: 'ONBOARDING', signInUsername: 'a'.repeat(64), signInTicket: 'T'.repeat(43) })
    ).toEqual({ kind: 'created', signIn: { username: 'a'.repeat(64), ticket: 'T'.repeat(43) } });
    expect(registrationOutcome({ userId: 'u1', status: 'ONBOARDING', signInTicket: 'T'.repeat(43) })).toEqual({ kind: 'created' });
  });
});

describe('registration refusals after the code (409)', () => {
  it.each([
    ['REGISTRATION_IN_PROGRESS', 'in_progress'],
    ['REGISTRATION_CLEANUP_IN_PROGRESS', 'cleanup_in_progress'],
    ['NUMBER_NOT_RELEASED', 'number_not_released'],
    ['REGISTRATION_UNAVAILABLE', 'unavailable'],
    ['REGISTRATION_FAILED', 'failed'],
  ])('%s maps to %s', (code, reason) => {
    expect(registrationRefusalReason(code)).toBe(reason);
  });

  it('is null for any other code', () => {
    expect(registrationRefusalReason('OTP_INVALID')).toBeNull();
    expect(registrationRefusalReason(undefined)).toBeNull();
  });

  it('REGISTRATION_UNAVAILABLE says to contact support', () => {
    expect(REGISTRATION_REFUSAL_COPY.unavailable).toMatch(/support@onehook\.club/);
  });

  it('INVITE_PHONE_MISMATCH never says which number', () => {
    expect(inviteUnavailableReason('INVITE_PHONE_MISMATCH')).toBe('phone_mismatch');
    const copy = inviteUnavailableCopy('phone_mismatch', 'code');
    expect(copy.title).toBe('This invite was sent to a different number');
    expect(`${copy.title} ${copy.detail}`).not.toMatch(/\d{4}/);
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

  it('ACCOUNT_UNAVAILABLE says the account is being deleted, with no time', () => {
    expect(accountUnavailableMessage()).toBe('This number\u2019s account is being deleted. Try again later.');
    void secs;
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
            <Route path="/login" element={<LoginProbe />} />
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

  /** The sign-in route, showing the restriction it was handed (the restricted screen's input). */
  function LoginProbe() {
    const state = useLocation().state;
    const restriction = restrictionFromLocationState(state);
    const identifier = (state as { identifier?: unknown } | null)?.identifier;
    return (
      <>
        <p>login screen</p>
        {restriction && <pre data-testid="restriction">{JSON.stringify(restriction)}</pre>}
        {typeof identifier === 'string' && <p data-testid="login-identifier">{identifier}</p>}
      </>
    );
  }
  const handedRestriction = async () => JSON.parse((await screen.findByTestId('restriction')).textContent ?? 'null');

  /**
   * A ticket shaped like Identity's (`<base64url JSON>.<mac>`) naming `subject`. The app must never read it:
   * the tests below give it a payload that contradicts `subjectKind`.
   */
  const ticketFor = (subject: string) =>
    `${btoa(JSON.stringify({ v: 1, p: 'appeal', s: subject, e: Date.now() + 1_800_000 })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.bWFj`;
  /** The SDK exception for RegisterPhone's 403 AccountRestrictedError. */
  const restrictedRefusal = (body: Record<string, unknown>) =>
    Object.assign(new Error('UnknownError'), { name: 'AccountRestrictedError', $metadata: { httpStatusCode: 403 }, error: 'Restricted', ...body });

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

  it('never shows a time, even if the server sends retryAt, and leaves the code step', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({
      userId: 'u1',
      status: 'ACCOUNT_UNAVAILABLE',
      retryAt: Math.floor(Date.now() / 1000) + 3 * 3600,
    } as never);
    await submitCode();
    expect(await screen.findByText(EXISTING_ACCOUNT_COPY.unavailable)).toBeTruthy();
    expect(screen.queryByText(/after|tomorrow|\d:\d\d/)).toBeNull();
    expect(screen.queryByLabelText(/verification code/i)).toBeNull();
    expect(screen.getByLabelText(/phone number/i)).toBeTruthy();
  });

  it('a refused ticket sign-in (suspended) opens the restricted screen, with the appeal ticket it carries', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue(existing as never);
    const until = Date.UTC(2031, 0, 2, 10, 30);
    auth.signInWithTicket.mockRejectedValue(
      new Error(`PreTokenGeneration failed with error ACCOUNT_SUSPENDED:${until};ticket=abc_-1.def-_2.`)
    );
    await submitCode();
    expect(await handedRestriction()).toEqual({
      state: 'SUSPENDED',
      until,
      ticket: 'abc_-1.def-_2',
      subject: 'account',
      source: 'sign-in',
    });
  });

  it('RegisterPhone 403 ACCOUNT_BANNED, subjectKind USER: the account screen, with its ticket', async () => {
    const ticket = ticketFor(`ledger:${'a'.repeat(64)}`);
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(
      restrictedRefusal({ code: 'ACCOUNT_BANNED', appealTicket: ticket, subjectKind: 'USER' })
    );
    await submitCode();
    expect(await handedRestriction()).toEqual({ state: 'BANNED', ticket, subject: 'account', source: 'registration' });
    expect(auth.signInWithTicket).not.toHaveBeenCalled();
  });

  it('RegisterPhone 403 ACCOUNT_BANNED, subjectKind LEDGER (no account): the ledger variant', async () => {
    const ticket = ticketFor('9b2f6c1e-1111-4222-8333-444455556666');
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(
      restrictedRefusal({ code: 'ACCOUNT_BANNED', appealTicket: ticket, subjectKind: 'LEDGER' })
    );
    await submitCode();
    expect(await handedRestriction()).toEqual({ state: 'BANNED', ticket, subject: 'ledger', source: 'registration' });
  });

  it('RegisterPhone 403 without subjectKind (an older backend): the account screen, whatever the ticket holds', async () => {
    const ticket = ticketFor(`ledger:${'a'.repeat(64)}`);
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(restrictedRefusal({ code: 'ACCOUNT_BANNED', appealTicket: ticket }));
    await submitCode();
    expect(await handedRestriction()).toEqual({ state: 'BANNED', ticket, subject: 'account', source: 'registration' });
  });

  it('RegisterPhone 403 ACCOUNT_SUSPENDED keeps `until`', async () => {
    const ticket = ticketFor('9b2f6c1e-1111-4222-8333-444455556666');
    const until = Date.UTC(2031, 5, 1);
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(
      restrictedRefusal({ code: 'ACCOUNT_SUSPENDED', until, appealTicket: ticket, subjectKind: 'USER' })
    );
    await submitCode();
    expect(await handedRestriction()).toEqual({ state: 'SUSPENDED', until, ticket, subject: 'account', source: 'registration' });
  });

  it('falls back to the generic message when the ticket sign-in fails for another reason', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue(existing as never);
    auth.signInWithTicket.mockRejectedValue(new Error('network'));
    await submitCode();
    await waitFor(() => expect(screen.getByText(EXISTING_ACCOUNT_COPY.signInFailed)).toBeTruthy());
  });

  it('still sends a new account without a ticket to sign in', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({ userId: 'u1', status: 'ONBOARDING' } as never);
    await submitCode();
    expect(await screen.findByText('login screen')).toBeTruthy();
    expect(auth.signInWithTicket).not.toHaveBeenCalled();
  });

  it('signs a new account in with its ticket (no second code) and continues to setup', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({
      userId: 'u1',
      status: 'ONBOARDING',
      signInUsername: 'a'.repeat(64),
      signInTicket: 'T'.repeat(43),
    } as never);
    await submitCode();
    expect(await screen.findByText('setup screen')).toBeTruthy();
    expect(auth.signInWithTicket).toHaveBeenCalledWith('a'.repeat(64), 'T'.repeat(43));
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('a refused ticket for a new account falls back to the sign-in screen', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockResolvedValue({
      userId: 'u1',
      status: 'ONBOARDING',
      signInUsername: 'a'.repeat(64),
      signInTicket: 'T'.repeat(43),
    } as never);
    auth.signInWithTicket.mockRejectedValue(new Error('Sign-in with your verified number was not accepted.'));
    await submitCode();
    expect(await screen.findByText('login screen')).toBeTruthy();
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  const conflict = (code: string) =>
    Object.assign(new Error('UnknownError'), { code, error: 'raw server text', $metadata: { httpStatusCode: 409 } });

  it('REGISTRATION_IN_PROGRESS (a simultaneous registration won): says so, and "Sign in" goes to sign-in with the number', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValueOnce(
      Object.assign(new Error('UnknownError'), {
        code: 'REGISTRATION_IN_PROGRESS',
        error: 'This number is already being registered. Sign in instead.',
        $metadata: { httpStatusCode: 409 },
      })
    );
    await submitCode();
    expect((await screen.findAllByText('This number is already being registered. Sign in instead.')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/code has expired/i)).toBeNull();
    const signIn = screen.getByRole('button', { name: 'Sign in' });
    expect(signIn.getAttribute('data-track-id')).toBe('redeem_invite.login');
    fireEvent.click(signIn);
    expect(await screen.findByText('login screen')).toBeTruthy();
    expect(screen.getByTestId('login-identifier').textContent).toBe(PHONE);
    expect(auth.signInWithTicket).not.toHaveBeenCalled();
  });

  it.each([
    'REGISTRATION_CLEANUP_IN_PROGRESS',
    'NUMBER_NOT_RELEASED',
    'REGISTRATION_UNAVAILABLE',
    'REGISTRATION_FAILED',
  ])('%s: its own message, on the code step with the code kept for another try', async (code) => {
    const register = vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValueOnce(conflict(code));
    await submitCode();
    const message = REGISTRATION_REFUSAL_COPY[registrationRefusalReason(code)!];
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    expect(screen.queryByText('raw server text')).toBeNull();
    const box = screen.getByLabelText(/verification code/i) as HTMLInputElement;
    expect(box.value).toBe('123456');
    // The same code goes again.
    register.mockResolvedValueOnce({ userId: 'u1', status: 'ONBOARDING' } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    expect(await screen.findByText('login screen')).toBeTruthy();
    expect(register).toHaveBeenLastCalledWith(PHONE, '123456', 'OHK-1234-5678', undefined);
  });

  it('INVITE_PHONE_MISMATCH: says the invite was sent to a different number', async () => {
    vi.spyOn(IdentityApi, 'registerPhone').mockRejectedValue(
      Object.assign(new Error('UnknownError'), { code: 'INVITE_PHONE_MISMATCH', $metadata: { httpStatusCode: 400 } })
    );
    await submitCode();
    expect((await screen.findAllByText(/This invite was sent to a different number/)).length).toBeGreaterThan(0);
  });

  it('a phone-bound invite says so on the phone step', async () => {
    vi.spyOn(IdentityApi, 'validateInvite').mockResolvedValue({ phoneBound: true, usedCount: 0, maxUses: 1 } as never);
    render(
      <MemoryRouter initialEntries={['/redeem']}>
        <ToastProvider>
          <Routes>
            <Route path="/redeem" element={<RedeemInvite />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );
    fireEvent.change(screen.getByLabelText(/invite code/i), { target: { value: 'OHK-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Redeem Invite' }));
    expect((await screen.findByTestId('invite-phone-bound')).textContent).toBe(PHONE_BOUND_INVITE_NOTE);
  });
});
