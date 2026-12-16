// @vitest-environment jsdom
/**
 * Password AutoFill markup (Apple Passwords / iCloud Keychain in Safari, Chrome and Edge password
 * managers) on the sign-in steps (components/auth/Login.tsx), the forgot / set password step and the
 * onboarding password step (components/onboarding/OnboardingWizard.tsx): each step is its own form with
 * a submit button; identifier inputs are `username`; the code-or-password box switches between
 * `one-time-code` and `current-password` with its mode; steps without a visible username carry a
 * visually hidden one with the account's identifier; new passwords are `new-password` with Apple's
 * `passwordrules` for the OneHook rule.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

vi.mock('../api/sdk-client', () => ({ sdkClient: {} }));
vi.mock('../lib/local-dev', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/local-dev')>();
  return { ...actual, isLocalDevHost: (hostname?: string) => (hostname === undefined ? false : actual.isLocalDevHost(hostname)) };
});

import { ToastProvider } from '../components/common/Toast';
import { Login, SIGN_IN_COPY } from '../components/auth/Login';
import { OnboardingWizard } from '../components/onboarding/OnboardingWizard';
import * as cognitoMod from '../lib/cognito-auth';
import { IdentityApi } from '../api/identity';
import { ProfileApi } from '../api/profile';
import { useAppStore } from '../store/app-store';
import { NEW_PASSWORD_AUTOFILL, PASSWORD_RULES_DESCRIPTOR } from '../lib/password-autofill';
import { passwordError } from '../lib/account-setup';

const auth = {
  getAvailableFirstFactors: vi.fn(),
  // The onboarding wizard checks the session like the app shell (hooks/use-session-ended.ts).
  checkSession: vi.fn(async () => 'valid' as const),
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
const MFA_CODE = { isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_SMS_CODE' } };
const EMAIL = 'asha@onehook.club';
const PHONE = '+918130928886';
const RULES = 'minlength: 12; required: lower, upper; required: digit; required: special;';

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
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
});

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  useAppStore.setState({ isAuthenticated: false, currentUser: null });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.getAvailableFirstFactors.mockResolvedValue(['PASSWORD_SRP', 'PASSWORD']);
  auth.requestOtp.mockResolvedValue(CODE_SENT);
  auth.confirmLogin.mockResolvedValue(SIGNED_IN);
  auth.loginWithPassword.mockResolvedValue(SIGNED_IN);
  auth.requestPasswordReset.mockResolvedValue({});
  auth.confirmPasswordSet.mockResolvedValue(undefined);
  auth.logout.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const wrap = (node: ReactNode) => (
  <MemoryRouter>
    <ToastProvider>{node}</ToastProvider>
  </MemoryRouter>
);

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const phoneBox = () => input('Phone number, without the country code');
const signInButton = () => screen.getByRole('button', { name: /^Sign in$/ }) as HTMLButtonElement;
const secretBox = () => input(SIGN_IN_COPY.codeOrPasswordLabel);
const hiddenUsernames = () => [...document.querySelectorAll<HTMLInputElement>('input[aria-hidden="true"][name="username"]')];

/** The field is inside a real <form> that has its own submit button. */
function expectInSubmittableForm(field: HTMLInputElement) {
  expect(field.form).toBeInstanceOf(HTMLFormElement);
  expect(field.form!.querySelector('button[type="submit"]')).not.toBeNull();
}

/** A visually hidden (not type=hidden, not display:none), non-interactive username carrying `value`. */
function expectHiddenUsername(value: string, form: HTMLFormElement | null) {
  const fields = hiddenUsernames();
  expect(fields).toHaveLength(1);
  const [field] = fields;
  expect(field.type).toBe('text');
  expect(field.getAttribute('autocomplete')).toBe('username');
  expect(field.value).toBe(value);
  expect(field.readOnly).toBe(true);
  expect(field.tabIndex).toBe(-1);
  expect(field.className).toBe('sr-only');
  expect(field.hidden).toBe(false);
  expect(field.style.display).not.toBe('none');
  expect(field.hasAttribute('data-track-id')).toBe(false);
  expect(field.form).toBe(form);
  return field;
}

function expectNewPassword(field: HTMLInputElement, name: string) {
  expect(field.type).toBe('password');
  expect(field.name).toBe(name);
  expect(field.getAttribute('autocomplete')).toBe('new-password');
  expect(field.getAttribute('passwordrules')).toBe(RULES);
}

function renderMode(mode: 'Email' | 'Username') {
  render(wrap(<Login />));
  fireEvent.click(screen.getByRole('button', { name: mode }));
}

describe('the passwordrules descriptor', () => {
  it('is Apple\u2019s descriptor for 12+ characters with a letter, a number and a symbol', () => {
    expect(PASSWORD_RULES_DESCRIPTOR).toBe(RULES);
    expect(NEW_PASSWORD_AUTOFILL).toEqual({ type: 'password', autoComplete: 'new-password', passwordrules: RULES });
  });

  it('matches the rule the forms enforce (a password Safari could generate is accepted)', () => {
    // Shape of a Safari strong password: 20 characters, both cases, a digit, hyphens.
    expect(passwordError('vawdyp-6miMty-bodqed', 'vawdyp-6miMty-bodqed')).toBeNull();
    expect(passwordError('Abcdefghij1-', 'Abcdefghij1-')).toBeNull(); // exactly minlength
  });
});

describe('identifier step', () => {
  it('the phone tab suggests phone numbers, in a form with a submit button', () => {
    render(wrap(<Login />));
    const box = phoneBox();
    expect(box.name).toBe('username');
    expect(box.id).toBe('phone-national');
    expect(box.getAttribute('autocomplete')).toBe('tel-national');
    expectInSubmittableForm(box);
  });

  for (const filled of [PHONE, '+91 81309 28886', '+91-81309-28886']) {
    it(`a saved full international number filled in (${filled}) selects its country and signs in with E.164`, async () => {
      render(wrap(<Login />));
      fireEvent.change(phoneBox(), { target: { value: filled } });
      expect(phoneBox().value).toBe('81309 28886');
      expect(screen.getByRole('button', { name: /^Country: .*\+91$/ })).toBeTruthy();
      expect(signInButton().disabled).toBe(false);
      await act(async () => fireEvent.click(signInButton()));
      expect(auth.requestOtp).toHaveBeenCalledWith(PHONE);
    });
  }

  it('a saved number from another country (+1) is filled in too', async () => {
    render(wrap(<Login />));
    fireEvent.change(phoneBox(), { target: { value: '+14155552671' } });
    await act(async () => fireEvent.click(signInButton()));
    expect(auth.requestOtp).toHaveBeenCalledWith('+14155552671');
  });

  it('the email tab suggests email addresses', () => {
    renderMode('Email');
    const box = input('Email');
    expect(box.name).toBe('username');
    expect(box.id).toBe('identifier');
    expect(box.type).toBe('email');
    expect(box.getAttribute('autocomplete')).toBe('email');
    expectInSubmittableForm(box);
  });

  it('username mode: the username and a current-password in the same form', async () => {
    renderMode('Username');
    const user = input('Username');
    const password = input('Password');
    expect(user.name).toBe('username');
    expect(user.getAttribute('autocomplete')).toBe('username webauthn');
    expect(password.type).toBe('password');
    expect(password.name).toBe('password');
    expect(password.getAttribute('autocomplete')).toBe('current-password');
    expect(password.form).toBe(user.form);
    expectInSubmittableForm(password);

    fireEvent.change(user, { target: { value: 'asha' } });
    fireEvent.change(password, { target: { value: 'Correct-horse-1' } });
    await act(async () => fireEvent.click(signInButton()));
    expect(auth.loginWithPassword).toHaveBeenCalledWith('asha', 'Correct-horse-1');
  });
});

describe('code-or-password step', () => {
  async function toCodeStep(identifier: 'email' | 'phone') {
    if (identifier === 'email') {
      renderMode('Email');
      fireEvent.change(input('Email'), { target: { value: EMAIL } });
    } else {
      render(wrap(<Login />));
      fireEvent.change(phoneBox(), { target: { value: PHONE } });
    }
    const identifierForm = signInButton().form;
    await act(async () => fireEvent.click(signInButton()));
    // Each step is its own form: the identifier form is gone once the code step shows.
    expect(identifierForm?.isConnected).toBe(false);
  }

  it('carries the submitted email as a hidden username in the code box\u2019s form', async () => {
    await toCodeStep('email');
    expectInSubmittableForm(secretBox());
    expectHiddenUsername(EMAIL, secretBox().form);
  });

  it('carries the submitted phone number in E.164 as the hidden username', async () => {
    await toCodeStep('phone');
    const field = expectHiddenUsername(PHONE, secretBox().form);
    // Before the code box, where password managers look for the password's username.
    expect(field.compareDocumentPosition(secretBox()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('autocomplete follows the mode: one-time-code for a code, current-password for a password', async () => {
    await toCodeStep('email');
    const box = secretBox();
    const mode = () => [box.type, box.getAttribute('autocomplete'), box.name];
    // Empty: a password field, so the browser offers the saved password for this account.
    expect(mode()).toEqual(['password', 'current-password', 'password']);
    fireEvent.change(box, { target: { value: '123456' } });
    expect(mode()).toEqual(['text', 'one-time-code', 'code']);
    box.focus();
    fireEvent.change(box, { target: { value: 'Correct-horse-1' } });
    expect(secretBox()).toBe(box);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('Correct-horse-1');
    expect(mode()).toEqual(['password', 'current-password', 'password']);
    fireEvent.change(box, { target: { value: '12' } });
    expect(mode()).toEqual(['text', 'one-time-code', 'code']);
    fireEvent.change(box, { target: { value: '' } });
    expect(mode()).toEqual(['password', 'current-password', 'password']);
  });

  it('a password still signs in with the identifier, and a code still verifies', async () => {
    await toCodeStep('email');
    fireEvent.change(secretBox(), { target: { value: 'Correct-horse-1' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Verify$/ })));
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, 'Correct-horse-1');

    cleanup();
    await toCodeStep('phone');
    fireEvent.change(secretBox(), { target: { value: '123456' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Verify$/ })));
    expect(auth.confirmLogin).toHaveBeenCalledWith('123456');
  });

  it('a code after a password sign-in (MFA) stays one-time-code and has no hidden username', async () => {
    auth.loginWithPassword.mockResolvedValueOnce(MFA_CODE);
    renderMode('Username');
    fireEvent.change(input('Username'), { target: { value: 'asha' } });
    fireEvent.change(input('Password'), { target: { value: 'Correct-horse-1' } });
    await act(async () => fireEvent.click(signInButton()));
    const box = input('Verification Code');
    fireEvent.change(box, { target: { value: '12ab' } });
    expect(box.type).toBe('text');
    expect(box.getAttribute('autocomplete')).toBe('one-time-code');
    expect(hiddenUsernames()).toHaveLength(0);
  });
});

describe('forgot or set a password', () => {
  async function toResetStep(identifier: 'email' | 'phone' | 'username') {
    if (identifier === 'email') {
      renderMode('Email');
      fireEvent.change(input('Email'), { target: { value: EMAIL } });
    } else if (identifier === 'username') {
      renderMode('Username');
      fireEvent.change(input('Username'), { target: { value: 'Asha' } });
    } else {
      render(wrap(<Login />));
      fireEvent.change(phoneBox(), { target: { value: PHONE } });
    }
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Forgot your password/i })));
  }

  it('code, new and confirm password carry the autofill attributes, with the email as hidden username', async () => {
    await toResetStep('email');
    const code = input('Verification Code');
    expect(code.name).toBe('code');
    expect(code.getAttribute('autocomplete')).toBe('one-time-code');
    expect(code.getAttribute('inputmode')).toBe('numeric');
    expectNewPassword(input('New Password'), 'new-password');
    expectNewPassword(input('Confirm Password'), 'confirm-password');
    expectInSubmittableForm(input('New Password'));
    expect(input('Confirm Password').form).toBe(input('New Password').form);
    const field = expectHiddenUsername(EMAIL, input('New Password').form);
    expect(field.compareDocumentPosition(input('New Password')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('the hidden username is the E.164 number being reset', async () => {
    await toResetStep('phone');
    expect(auth.requestPasswordReset).toHaveBeenCalledWith(PHONE);
    expectHiddenUsername(PHONE, input('New Password').form);
  });

  it('the hidden username is the normalised username being reset', async () => {
    await toResetStep('username');
    expect(auth.requestPasswordReset).toHaveBeenCalledWith('asha');
    expectHiddenUsername('asha', input('New Password').form);
  });

  it('setting the password still works', async () => {
    await toResetStep('email');
    fireEvent.change(input('Verification Code'), { target: { value: '111222' } });
    fireEvent.change(input('New Password'), { target: { value: 'New-password1' } });
    fireEvent.change(input('Confirm Password'), { target: { value: 'New-password1' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Set Password$/ })));
    expect(auth.confirmPasswordSet).toHaveBeenCalledWith(EMAIL, '111222', 'New-password1');
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, 'New-password1');
  });
});

describe('onboarding password step', () => {
  async function toPasswordStep(user: { phoneNumber?: string; email?: string; username?: string }) {
    useAppStore.setState({
      currentUser: {
        id: 'sub-asha',
        displayName: 'Asha',
        birthDetails: { date: '1990-01-01', provisional: false },
      } as never,
    });
    vi.spyOn(ProfileApi, 'getMine').mockRejectedValue(Object.assign(new Error('none'), { status: 404 }));
    vi.spyOn(ProfileApi, 'upsertChat').mockResolvedValue({} as never);
    const getUser = vi
      .spyOn(IdentityApi, 'getUser')
      .mockResolvedValue({ userId: 'sub-asha', hasPassword: false, ...user } as never);
    const setPassword = vi.spyOn(IdentityApi, 'setPassword').mockResolvedValue({} as never);
    render(wrap(<OnboardingWizard />));
    await waitFor(() => expect(getUser).toHaveBeenCalledWith('sub-asha'));
    await act(async () => undefined); // GetUser prefill applied
    const next = () => screen.getByRole('button', { name: /^(Continue|Skip photo & continue)$/ });
    await act(async () => fireEvent.click(next())); // basics
    await act(async () => fireEvent.click(next())); // photo
    await act(async () => fireEvent.click(next())); // username (unchanged)
    expect(screen.getByRole('heading', { name: 'Add a Password' })).toBeTruthy();
    return { setPassword, continueButton: next as () => HTMLButtonElement };
  }

  it('new and confirm passwords carry new-password and the rules, in a form with a submit button', async () => {
    const { continueButton } = await toPasswordStep({ phoneNumber: PHONE, email: EMAIL, username: 'asha' });
    const password = input('Password');
    const confirm = input('Confirm password');
    expectNewPassword(password, 'new-password');
    expectNewPassword(confirm, 'confirm-password');
    expect(confirm.form).toBe(password.form);
    expect(continueButton().type).toBe('submit');
    expect(continueButton().form).toBe(password.form);
    expect(continueButton().getAttribute('data-track-id')).toBe('onboarding.next');
    expect(continueButton().getAttribute('data-track-value')).toBe('password');
    expectHiddenUsername(PHONE, password.form);
  });

  it('the hidden username falls back to the email, then the username', async () => {
    await toPasswordStep({ email: EMAIL, username: 'asha' });
    expectHiddenUsername(EMAIL, input('Password').form);
    cleanup();
    await toPasswordStep({ username: 'asha' });
    expectHiddenUsername('asha', input('Password').form);
  });

  it('Show password still unmasks both, keeping the other attributes', async () => {
    await toPasswordStep({ phoneNumber: PHONE, username: 'asha' });
    fireEvent.click(screen.getByLabelText('Show password'));
    expect(input('Password').type).toBe('text');
    expect(input('Password').getAttribute('passwordrules')).toBe(RULES);
    expect(input('Confirm password').type).toBe('text');
  });

  it('Continue sets the password once and moves on', async () => {
    const { setPassword, continueButton } = await toPasswordStep({ phoneNumber: PHONE, username: 'asha' });
    fireEvent.change(input('Password'), { target: { value: 'New-password1' } });
    fireEvent.change(input('Confirm password'), { target: { value: 'New-password1' } });
    await act(async () => fireEvent.click(continueButton()));
    expect(setPassword).toHaveBeenCalledTimes(1);
    expect(setPassword).toHaveBeenCalledWith('New-password1');
    expect(screen.queryByLabelText('Confirm password')).toBeNull();
  });
});
