// @vitest-environment jsdom
/**
 * Sign-in to an account that is being deleted (lib/existing-account.ts `accountDeletingMessage`,
 * components/auth/Login.tsx, lib/passkey-account-picker.ts). The backend reveals the deletion only after
 * the person proves they own the account (OneHookBackend c3b1522): the code is sent and a wrong code
 * behaves as for any account; only a correct code answer fails with UserLambdaValidationException
 * "DefineAuthChallenge failed with error ACCOUNT_DELETING:<retryAt>." (bare "…ACCOUNT_DELETING." under a
 * hold). Only the correct password gets NotAuthorizedException "User is disabled." (deletion is the only
 * thing that disables a user). Google/Apple refuse only after the token verifies (AuthSocial 400
 * `code: ACCOUNT_DELETING[:<retryAt>]`, or the same DefineAuthChallenge string); PreTokenGeneration keeps
 * ACCOUNT_DELETING as the backstop. Identity's code-request APIs never answer ACCOUNT_DELETING. Every such
 * refusal says "This account is being deleted." (with when a new account can use the number, when known).
 * Other NotAuthorizedExceptions are untouched.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const host = vi.hoisted(() => ({ local: false }));
vi.mock('../lib/local-dev', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/local-dev')>();
  return {
    ...actual,
    isLocalDevHost: (hostname?: string) => (hostname === undefined ? host.local : actual.isLocalDevHost(hostname)),
  };
});
const saved = vi.hoisted(() => ({ enabled: false, value: null as null | { id: string; password: string } }));
vi.mock('../lib/saved-password', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/saved-password')>();
  return { ...actual, canGetSavedPassword: () => saved.enabled, getSavedPassword: async () => saved.value };
});

import { ToastProvider } from '../components/common/Toast';
import { Login, SIGN_IN_COPY, signInFailureMessage } from '../components/auth/Login';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { ApiError } from '../lib/api-client';
import { loadRememberedAccounts, recordSignIn, maskPhone } from '../lib/remembered-accounts';
import {
  ACCOUNT_DELETING_COPY,
  accountDeletingMessage,
  formatRetryTime,
  signInRefusalMessage,
} from '../lib/existing-account';
import { describePasskeySignInError, PASSKEY_SIGN_IN_COPY } from '../lib/passkey-account-picker';

const DELETING = 'This account is being deleted.';
const until = (time: string) =>
  `This account is being deleted. You can create a new account with this number after ${time}.`;
const notAuthorized = (message: string) => Object.assign(new Error(message), { name: 'NotAuthorizedException' });
const disabled = () => notAuthorized('User is disabled.');
const lambda = (trigger: string, suffix: string) =>
  Object.assign(new Error(`${trigger} failed with error ${suffix}.`), { name: 'UserLambdaValidationException' });

describe('accountDeletingMessage', () => {
  // 12 Dec 2026, 10:00 local time.
  const now = new Date(2026, 11, 12, 10, 0, 0);
  const secs = (d: Date) => Math.floor(d.getTime() / 1000);
  const laterToday = new Date(2026, 11, 12, 21, 45);
  const tomorrow = new Date(2026, 11, 13, 1, 5);
  const nextWeek = new Date(2026, 11, 19, 9, 30);

  it('"User is disabled." (NotAuthorizedException) is the account being deleted, without a time', () => {
    expect(accountDeletingMessage(disabled(), now)).toBe(DELETING);
    expect(ACCOUNT_DELETING_COPY.deleting).toBe(DELETING);
  });

  it('never maps other NotAuthorizedException messages', () => {
    for (const message of [
      'Incorrect username or password.',
      'Password attempts exceeded',
      'Invalid session for the user, session is expired.',
      'Access Token has been revoked',
      'User is disabled because of something else entirely',
    ]) {
      expect(accountDeletingMessage(notAuthorized(message), now), message).toBeNull();
    }
    expect(accountDeletingMessage(undefined, now)).toBeNull();
    expect(accountDeletingMessage(new Error('Network error'), now)).toBeNull();
  });

  it.each(['DefineAuthChallenge', 'PreAuthentication', 'CreateAuthChallenge', 'PreTokenGeneration'])(
    '%s: ACCOUNT_DELETING:<epochSeconds> says when, ACCOUNT_DELETING alone does not',
    (trigger) => {
      expect(accountDeletingMessage(lambda(trigger, `ACCOUNT_DELETING:${secs(laterToday)}`), now)).toBe(
        until(formatRetryTime(laterToday, now))
      );
      expect(accountDeletingMessage(lambda(trigger, 'ACCOUNT_DELETING'), now)).toBe(DELETING);
    }
  );

  it('formats the time as today, tomorrow, or a date and time', () => {
    const at = (d: Date) => accountDeletingMessage(new Error(`ACCOUNT_DELETING:${secs(d)}`), now, 'en-US');
    const time = (d: Date) => new Intl.DateTimeFormat('en-US', { timeStyle: 'short' }).format(d);
    expect(at(laterToday)).toBe(until(time(laterToday)));
    expect(at(tomorrow)).toBe(until(`tomorrow at ${time(tomorrow)}`));
    expect(at(nextWeek)).toBe(
      until(new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeStyle: 'short' }).format(nextWeek))
    );
    // Already past: no time.
    expect(accountDeletingMessage(new Error(`ACCOUNT_DELETING:${secs(now) - 60}`), now)).toBe(DELETING);
  });

  it('Identity 400 code ACCOUNT_DELETING: the time from retryAt or from the message suffix', () => {
    const t = secs(tomorrow);
    const expected = until(formatRetryTime(tomorrow, now));
    // ApiError (callSdk) keeps the SDK exception as details.
    expect(
      accountDeletingMessage(
        new ApiError('This account is being deleted.', 400, 'ACCOUNT_DELETING', { code: 'ACCOUNT_DELETING', retryAt: t }),
        now
      )
    ).toBe(expected);
    // A raw SDK exception: body fields copied onto it, `message` is the SDK placeholder.
    expect(
      accountDeletingMessage(
        Object.assign(new Error('UnknownError'), { code: 'ACCOUNT_DELETING', error: 'Being deleted', retryAt: String(t), $metadata: { httpStatusCode: 400 } }),
        now
      )
    ).toBe(expected);
    expect(
      accountDeletingMessage(new ApiError(`Account deleting ACCOUNT_DELETING:${t}`, 400, 'ACCOUNT_DELETING'), now)
    ).toBe(expected);
    expect(accountDeletingMessage(new ApiError('Being deleted', 400, 'ACCOUNT_DELETING'), now)).toBe(DELETING);
    expect(accountDeletingMessage(new ApiError('Bad request', 400, 'VALIDATION'), now)).toBeNull();
  });
});

describe('signInRefusalMessage', () => {
  it('ACCOUNT_DELETING is never shown as a suspension; the gate\u2019s other refusals are unchanged', () => {
    const msg = signInRefusalMessage(lambda('PreAuthentication', 'ACCOUNT_DELETING'));
    expect(msg).toBe(DELETING);
    expect(msg).not.toMatch(/paused/);
    expect(signInRefusalMessage(disabled())).toBe(DELETING);
    expect(signInRefusalMessage('ACCOUNT_SUSPENDED')).toBe('This account is paused for now.');
    expect(signInRefusalMessage(new Error('PreTokenGeneration failed with error ACCOUNT_BANNED.'))).toBe(
      'This account can\u2019t be used on OneHook.'
    );
    expect(signInRefusalMessage(notAuthorized('Incorrect username or password.'))).toBeNull();
  });

  it('signInFailureMessage: the refusal, else the error\u2019s message, else the fallback', () => {
    expect(signInFailureMessage(disabled(), 'x')).toBe(DELETING);
    expect(signInFailureMessage(new Error('Something else'), 'x')).toBe('Something else');
    expect(signInFailureMessage({}, 'fallback')).toBe('fallback');
  });
});

describe('passkey sign-in', () => {
  it('describePasskeySignInError: deletion is not "That passkey wasn\u2019t accepted"', () => {
    expect(describePasskeySignInError(disabled())).toEqual({ kind: 'error', message: DELETING });
    expect(describePasskeySignInError(lambda('PreTokenGeneration', 'ACCOUNT_DELETING'))).toEqual({
      kind: 'error',
      message: DELETING,
    });
    expect(describePasskeySignInError(notAuthorized('Incorrect username or password.'))).toEqual({
      kind: 'rejected',
      message: PASSKEY_SIGN_IN_COPY.rejected,
    });
  });
});

// ── Every sign-in path of the Login screen ──────────────────────────────────

const auth = {
  getAvailableFirstFactors: vi.fn(),
  loginWithPasskey: vi.fn(),
  requestOtp: vi.fn(),
  confirmLogin: vi.fn(),
  loginWithPassword: vi.fn(),
  requestPasswordReset: vi.fn(),
  confirmPasswordSet: vi.fn(),
  signInWithGoogle: vi.fn(),
  signInWithApple: vi.fn(),
  logout: vi.fn(),
};
const SIGNED_IN = { isSignedIn: true, nextStep: { signInStep: 'DONE' } };
const CODE_SENT = { isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_CUSTOM_CHALLENGE' } };
const PHONE = '+919876548886';
const credentialsGet = vi.fn();

beforeAll(() => {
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
  if (typeof window.localStorage?.getItem !== 'function') {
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
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: credentialsGet } });
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
});

beforeEach(() => {
  host.local = false;
  saved.enabled = false;
  saved.value = null;
  window.localStorage.clear();
  vi.clearAllMocks();
  useAppStore.setState({ isAuthenticated: false, currentUser: null });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  Object.defineProperty(globalThis, 'PublicKeyCredential', {
    configurable: true,
    writable: true,
    value: { getClientCapabilities: async () => ({ immediateGet: false }) },
  });
  auth.getAvailableFirstFactors.mockResolvedValue(['PASSWORD_SRP', 'PASSWORD']);
  auth.requestOtp.mockResolvedValue(CODE_SENT);
  auth.confirmLogin.mockResolvedValue(SIGNED_IN);
  auth.loginWithPassword.mockResolvedValue(SIGNED_IN);
  auth.loginWithPasskey.mockResolvedValue(SIGNED_IN);
  auth.logout.mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(globalThis, 'PublicKeyCredential', { configurable: true, writable: true, value: undefined });
});

const wrap = (node: ReactNode) => (
  <MemoryRouter>
    <ToastProvider>{node}</ToastProvider>
  </MemoryRouter>
);
const shown = async (text: string) => {
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
  expect(useAppStore.getState().isAuthenticated).toBe(false);
};
const enterPhone = () =>
  fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: PHONE } });
const signIn = () => act(async () => fireEvent.click(screen.getByRole('button', { name: /^Sign in$/ })));
async function toCodeStep() {
  render(wrap(<Login />));
  enterPhone();
  await signIn();
  expect(screen.getByRole('heading', { name: SIGN_IN_COPY.codeOrPasswordHeading })).toBeTruthy();
}
const submitSecret = async (value: string) => {
  fireEvent.change(screen.getByLabelText(SIGN_IN_COPY.codeOrPasswordLabel), { target: { value } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Verify$/ })));
};
const inThreeDays = () => {
  const at = new Date(Date.now() + 3 * 24 * 3600 * 1000);
  at.setSeconds(0, 0);
  return { secs: Math.floor(at.getTime() / 1000), text: until(formatRetryTime(at)) };
};

describe('Login: every sign-in path', () => {
  it('identifier submit: the code is sent; only the correct code answer says DefineAuthChallenge ACCOUNT_DELETING:<time>', async () => {
    const t = inThreeDays();
    await toCodeStep();
    expect(auth.requestOtp).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(DELETING)).toBeNull();
    auth.confirmLogin.mockRejectedValue(lambda('DefineAuthChallenge', `ACCOUNT_DELETING:${t.secs}`));
    await submitSecret('123456');
    await shown(t.text);
  });

  it('a wrong code (confirmLogin resolves to a non-signed-in step) still says "Invalid verification code"', async () => {
    await toCodeStep();
    auth.confirmLogin.mockResolvedValue(CODE_SENT);
    await submitSecret('000000');
    expect((await screen.findAllByText(/Invalid verification code/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(DELETING)).toBeNull();
    expect(screen.queryByText(/This account is being deleted/)).toBeNull();
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it('correct code under a hold: bare DefineAuthChallenge ACCOUNT_DELETING says "This account is being deleted."', async () => {
    await toCodeStep();
    auth.confirmLogin.mockRejectedValue(lambda('DefineAuthChallenge', 'ACCOUNT_DELETING'));
    await submitSecret('123456');
    await shown(DELETING);
    expect(screen.queryByText(/You can create a new account/)).toBeNull();
  });

  it('username + password: a wrong password is not the deletion; only the correct one gets "User is disabled."', async () => {
    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: 'Username' }));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'asha_k' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Wrong-Horse-1!' } });
    auth.loginWithPassword.mockRejectedValueOnce(notAuthorized('Incorrect username or password.'));
    await signIn();
    expect(auth.loginWithPassword).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(DELETING)).toBeNull();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Correct-Horse-1!' } });
    auth.loginWithPassword.mockRejectedValueOnce(disabled());
    await signIn();
    await shown(DELETING);
  });

  it('username + password: CreateAuthChallenge ACCOUNT_DELETING', async () => {
    auth.loginWithPassword.mockRejectedValue(lambda('CreateAuthChallenge', 'ACCOUNT_DELETING'));
    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: 'Username' }));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'asha_k' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Correct-Horse-1!' } });
    await signIn();
    await shown(DELETING);
  });

  it('code answer: PreTokenGeneration ACCOUNT_DELETING:<time>', async () => {
    const t = inThreeDays();
    await toCodeStep();
    auth.confirmLogin.mockRejectedValue(lambda('PreTokenGeneration', `ACCOUNT_DELETING:${t.secs}`));
    await submitSecret('123456');
    await shown(t.text);
  });

  it('password answer in the code box: "User is disabled." (a wrong password still says so)', async () => {
    await toCodeStep();
    auth.loginWithPassword.mockRejectedValueOnce(notAuthorized('Incorrect username or password.'));
    await submitSecret('Correct-Horse-1!');
    expect((await screen.findAllByText(SIGN_IN_COPY.wrongPassword)).length).toBeGreaterThan(0);
    expect(screen.queryByText(DELETING)).toBeNull();
    auth.loginWithPassword.mockRejectedValueOnce(disabled());
    await submitSecret('Correct-Horse-1!');
    await shown(DELETING);
  });

  it('resend code: the resend succeeds; the following correct code is refused', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await toCodeStep();
      // The 60 s resend cooldown starts on the code step.
      for (let i = 0; i < 61; i += 1) await act(async () => void vi.advanceTimersByTime(1000));
      const resend = screen.getByRole('button', { name: /Resend/i }) as HTMLButtonElement;
      expect(resend.disabled).toBe(false);
      await act(async () => fireEvent.click(resend));
      expect(auth.requestOtp).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(DELETING)).toBeNull();
      auth.confirmLogin.mockRejectedValue(lambda('DefineAuthChallenge', 'ACCOUNT_DELETING'));
      await submitSecret('123456');
      await shown(DELETING);
    } finally {
      vi.useRealTimers();
    }
  });

  it('saved password: "User is disabled."', async () => {
    saved.enabled = true;
    saved.value = { id: PHONE, password: 'Correct-Horse-1!' };
    await toCodeStep();
    auth.loginWithPassword.mockRejectedValue(disabled());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: SIGN_IN_COPY.useSavedPassword })));
    await shown(DELETING);
  });

  it('passkey ("Continue as …"): "User is disabled."', async () => {
    recordSignIn({ username: 'opaque-asha', sub: 'sub-asha', maskedPhone: maskPhone(PHONE), hasPasskey: true }, 1_000);
    auth.loginWithPasskey.mockRejectedValue(disabled());
    render(wrap(<Login />));
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: /^Continue as/ })[0]));
    await shown(DELETING);
    expect(screen.queryByText(PASSKEY_SIGN_IN_COPY.rejected)).toBeNull();
    // The account is going away: this browser no longer offers "Continue as" for it.
    await waitFor(() => expect(loadRememberedAccounts().some((a) => a.sub === 'sub-asha')).toBe(false));
    expect(screen.queryByRole('button', { name: /^Continue as/ })).toBeNull();
  });

  it('passkey for a typed number: the factor probe answers normally; loginWithPasskey says ACCOUNT_DELETING:<time>', async () => {
    const t = inThreeDays();
    auth.getAvailableFirstFactors.mockResolvedValue(['WEB_AUTHN', 'PASSWORD_SRP', 'PASSWORD']);
    auth.loginWithPasskey.mockRejectedValue(lambda('PreTokenGeneration', `ACCOUNT_DELETING:${t.secs}`));
    render(wrap(<Login />));
    enterPhone();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a Passkey/i })));
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith(PHONE);
    await shown(t.text);
    expect(screen.queryByText(PASSKEY_SIGN_IN_COPY.rejected)).toBeNull();
  });

  it('Google: Identity 400 code ACCOUNT_DELETING with retryAt', async () => {
    const t = inThreeDays();
    auth.signInWithGoogle.mockRejectedValue(
      new ApiError('This account is being deleted.', 400, 'ACCOUNT_DELETING', { code: 'ACCOUNT_DELETING', retryAt: t.secs })
    );
    render(wrap(<Login />));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Sign in with Google/i })));
    await shown(t.text);
  });

  it('Apple: after the token verifies, DefineAuthChallenge ACCOUNT_DELETING', async () => {
    auth.signInWithApple.mockRejectedValue(lambda('DefineAuthChallenge', 'ACCOUNT_DELETING'));
    render(wrap(<Login />));
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: /Sign in with Apple/i })[0]));
    await shown(DELETING);
  });
});
