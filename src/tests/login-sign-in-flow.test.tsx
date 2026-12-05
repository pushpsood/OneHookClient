// @vitest-environment jsdom
/**
 * The sign-in flow for a phone number or email (components/auth/Login.tsx): "Sign in" asks Cognito
 * which first factors the account has. With a passkey it tries it in Chrome's Immediate UI mode when
 * the browser supports it, otherwise only for a remembered account with a passkey (falling back to a
 * code if it is cancelled or fails), and otherwise sends a code; the code step then takes the code or
 * the password. Also: setting a password signs straight in with it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

import { ToastProvider } from '../components/common/Toast';
import { Login, SIGN_IN_COPY } from '../components/auth/Login';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { maskPhone, recordSignIn } from '../lib/remembered-accounts';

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
const WITH_PASSKEY = ['PASSWORD_SRP', 'PASSWORD', 'WEB_AUTHN'];
const WITHOUT_PASSKEY = ['PASSWORD_SRP', 'PASSWORD'];
const EMAIL = 'asha@onehook.club';
const PHONE = '+919876548886';
const NOT_ALLOWED = () => Object.assign(new Error('The operation either timed out or was not allowed.'), { name: 'NotAllowedError' });

/** navigator.credentials.get as Amplify calls it during loginWithPasskey. */
const credentialsGet = vi.fn();
const COGNITO_REQUEST = () => ({
  publicKey: {
    challenge: new Uint8Array([1, 2, 3]),
    rpId: 'onehook.club',
    userVerification: 'required' as const,
    allowCredentials: [{ type: 'public-key' as const, id: new Uint8Array([9]) }],
  },
});
/** Stands in for Amplify's signIn(WEB_AUTHN): one WebAuthn get with Cognito's options, then signed in. */
async function amplifyPasskeySignIn() {
  await navigator.credentials.get(COGNITO_REQUEST());
  return SIGNED_IN;
}

/** `PublicKeyCredential` as this test's browser has it (undefined: no WebAuthn global at all). */
function setPublicKeyCredential(value: unknown) {
  Object.defineProperty(globalThis, 'PublicKeyCredential', { configurable: true, writable: true, value });
}
const supportImmediate = () => setPublicKeyCredential({ getClientCapabilities: async () => ({ immediateGet: true }) });

/** A remembered account on this browser for `phone`. */
function rememberAccount(phone: string, hasPasskey: boolean) {
  recordSignIn({ username: 'opaque-asha', sub: 'sub-asha', maskedPhone: maskPhone(phone), hasPasskey }, 1_000);
}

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
  window.localStorage.clear();
  vi.clearAllMocks();
  useAppStore.setState({ isAuthenticated: false, currentUser: null });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.getAvailableFirstFactors.mockResolvedValue(WITHOUT_PASSKEY);
  auth.loginWithPasskey.mockImplementation(amplifyPasskeySignIn);
  credentialsGet.mockResolvedValue({ type: 'public-key' });
  // Default browser: WebAuthn without Immediate UI mode (Safari, Firefox, older Chrome).
  setPublicKeyCredential({ getClientCapabilities: async () => ({ immediateGet: false }) });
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
  setPublicKeyCredential(undefined);
});

const wrap = (node: ReactNode) => (
  <MemoryRouter>
    <ToastProvider>{node}</ToastProvider>
  </MemoryRouter>
);

const signInButton = () => screen.getByRole('button', { name: /^Sign in$/ }) as HTMLButtonElement;

async function signInWithPhone(phone = PHONE) {
  render(wrap(<Login />));
  fireEvent.change(screen.getByLabelText('Phone number, without the country code'), {
    // A pasted international number selects its own country, whatever the default is.
    target: { value: phone },
  });
  await act(async () => fireEvent.click(signInButton()));
}

const errorText = () => document.querySelector('p.text-red-700');

function expectCodeStep(identifier: string) {
  expect(auth.requestOtp).toHaveBeenCalledWith(identifier);
  expect(screen.getByRole('heading', { name: SIGN_IN_COPY.codeOrPasswordHeading })).toBeTruthy();
  expect(screen.getByLabelText(SIGN_IN_COPY.codeOrPasswordLabel)).toBeTruthy();
  expect(errorText()).toBeNull();
  expect(useAppStore.getState().isAuthenticated).toBe(false);
}

function renderEmailMode() {
  render(wrap(<Login />));
  fireEvent.click(screen.getByRole('button', { name: 'Email' }));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: EMAIL } });
}

async function signInWithEmail() {
  renderEmailMode();
  await act(async () => fireEvent.click(signInButton()));
}

const secretBox = () => screen.getByLabelText(SIGN_IN_COPY.codeOrPasswordLabel) as HTMLInputElement;

async function submitSecret(value: string) {
  fireEvent.change(secretBox(), { target: { value } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Verify$/ })));
}

describe('identifier step', () => {
  it('the primary button says "Sign in" and the top explanation has no brackets', () => {
    render(wrap(<Login />));
    expect(signInButton().getAttribute('data-track-id')).toBe('login.submit');
    expect(signInButton().getAttribute('data-track-value')).toBe('sign_in');
    expect(screen.queryByRole('button', { name: /Send Code/i })).toBeNull();
    expect(screen.getByText(SIGN_IN_COPY.intro.phone)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    expect(screen.getByText(SIGN_IN_COPY.intro.email)).toBeTruthy();
    expect(signInButton().getAttribute('data-track-value')).toBe('sign_in');

    fireEvent.click(screen.getByRole('button', { name: 'Username' }));
    expect(screen.getByText(SIGN_IN_COPY.intro.username)).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(signInButton().getAttribute('data-track-value')).toBe('password');

    for (const text of Object.values(SIGN_IN_COPY.intro)) expect(text).not.toMatch(/[()[\]]/);
    expect(SIGN_IN_COPY.intro.phone).toBe(
      'Pick your country and enter your number. If this device has your passkey we’ll use it, otherwise we’ll text you a code.'
    );
    expect(SIGN_IN_COPY.intro.email).toBe(
      'Enter the email on your account. If this device has your passkey we’ll use it, otherwise we’ll email you a code.'
    );
  });

  it('has no "password instead" / "one-time code instead" toggle and no login.password_mode', () => {
    const { container } = render(wrap(<Login />));
    expect(screen.queryByRole('button', { name: /password instead|one-time code instead/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    expect(screen.queryByRole('button', { name: /password instead|one-time code instead/i })).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(container.querySelector('[data-track-id="login.password_mode"]')).toBeNull();
    expect(screen.getByRole('button', { name: /Forgot your password, or need to set one\?/i })).toBeTruthy();
  });
});

describe('Sign in (phone or email)', () => {
  it('with WEB_AUTHN and Immediate UI mode, signs in with an immediate passkey request and sends no code', async () => {
    supportImmediate();
    auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
    await signInWithEmail();
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledWith(EMAIL);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith(EMAIL);
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    const request = credentialsGet.mock.calls[0][0];
    expect(request.uiMode).toBe('immediate');
    expect(request.publicKey).not.toHaveProperty('allowCredentials');
    expect(request.publicKey).toMatchObject({ challenge: new Uint8Array([1, 2, 3]), rpId: 'onehook.club' });
    expect(navigator.credentials.get).toBe(credentialsGet);
    expect(auth.requestOtp).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('works the same for a phone number (E.164)', async () => {
    supportImmediate();
    auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
    await signInWithPhone();
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledWith(PHONE);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith(PHONE);
    expect(credentialsGet.mock.calls[0][0].uiMode).toBe('immediate');
    expect(auth.requestOtp).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('Immediate UI mode with no local passkey (NotAllowedError) requests the code and shows no error', async () => {
    supportImmediate();
    auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
    credentialsGet.mockRejectedValue(NOT_ALLOWED());
    await signInWithEmail();
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    expect(credentialsGet.mock.calls[0][0].uiMode).toBe('immediate');
    expect(navigator.credentials.get).toBe(credentialsGet);
    expectCodeStep(EMAIL);
  });

  it('a member who declines Chrome\'s immediate dialog ends up on the code step', async () => {
    supportImmediate();
    auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
    // Amplify reports the browser's NotAllowedError as its own passkey error.
    auth.loginWithPasskey.mockImplementation(async () => {
      await navigator.credentials.get(COGNITO_REQUEST());
      throw Object.assign(new Error('Passkey operation was cancelled.'), { name: 'PasskeyAuthenticationCanceled' });
    });
    await signInWithPhone();
    expectCodeStep(PHONE);
  });

  describe('without Immediate UI mode', () => {
    it.each([
      ['email (never remembered)', () => signInWithEmail(), EMAIL],
      ['phone, nothing remembered', () => signInWithPhone(), PHONE],
      [
        'phone remembered without a passkey',
        () => {
          rememberAccount(PHONE, false);
          return signInWithPhone();
        },
        PHONE,
      ],
      [
        'phone, a different number remembered with a passkey',
        () => {
          rememberAccount('+919876541234', true);
          return signInWithPhone();
        },
        PHONE,
      ],
    ])('%s: no passkey call at all, the code is requested', async (_label, signIn, identifier) => {
      auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
      await signIn();
      expect(auth.getAvailableFirstFactors).toHaveBeenCalledWith(identifier);
      expect(auth.loginWithPasskey).not.toHaveBeenCalled();
      expect(credentialsGet).not.toHaveBeenCalled();
      expectCodeStep(identifier);
    });

    it('a remembered account with a passkey gets the normal passkey request, and signs in', async () => {
      rememberAccount(PHONE, true);
      auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
      await signInWithPhone();
      expect(auth.loginWithPasskey).toHaveBeenCalledWith(PHONE);
      expect(credentialsGet).toHaveBeenCalledTimes(1);
      const request = credentialsGet.mock.calls[0][0];
      expect(request).not.toHaveProperty('uiMode');
      expect(request.publicKey.allowCredentials).toHaveLength(1);
      expect(auth.requestOtp).not.toHaveBeenCalled();
      expect(useAppStore.getState().isAuthenticated).toBe(true);
    });

    it('a remembered account with a passkey that is cancelled goes to the code', async () => {
      rememberAccount(PHONE, true);
      auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
      credentialsGet.mockRejectedValue(NOT_ALLOWED());
      await signInWithPhone();
      expect(auth.loginWithPasskey).toHaveBeenCalledWith(PHONE);
      expect(credentialsGet.mock.calls[0][0]).not.toHaveProperty('uiMode');
      expectCodeStep(PHONE);
    });

    it.each([
      ['no PublicKeyCredential', () => setPublicKeyCredential(undefined)],
      ['no getClientCapabilities', () => setPublicKeyCredential({})],
      [
        'getClientCapabilities throws',
        () =>
          setPublicKeyCredential({
            getClientCapabilities: () => {
              throw new TypeError('nope');
            },
          }),
      ],
      ['getClientCapabilities rejects', () => setPublicKeyCredential({ getClientCapabilities: async () => Promise.reject(new Error('nope')) })],
      ['getClientCapabilities returns nothing', () => setPublicKeyCredential({ getClientCapabilities: async () => undefined })],
    ])('%s is treated as unsupported', async (_label, arrange) => {
      arrange();
      auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
      await signInWithEmail();
      expect(auth.loginWithPasskey).not.toHaveBeenCalled();
      expect(credentialsGet).not.toHaveBeenCalled();
      expectCodeStep(EMAIL);
    });
  });

  it('without WEB_AUTHN, requests the code and shows "Enter code or password"', async () => {
    await signInWithEmail();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(auth.requestOtp).toHaveBeenCalledWith(EMAIL);
    expect(screen.getByRole('heading', { name: SIGN_IN_COPY.codeOrPasswordHeading })).toBeTruthy();
    expect(screen.getByText(SIGN_IN_COPY.codeOrPasswordSubtitle(EMAIL))).toBeTruthy();
    expect(screen.getByText(`Sent to ${EMAIL}`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wrong email?' })).toBeTruthy();
    expect(SIGN_IN_COPY.codeOrPasswordSubtitle(EMAIL)).toBe(
      'If this email has a OneHook account, we’ve emailed it a 6-digit code. Enter it, or your password if you’ve set one.'
    );
    expect(SIGN_IN_COPY.codeOrPasswordSubtitle('+919876548886')).toBe(
      'If this number has a OneHook account, we’ve texted it a 6-digit code. Enter it, or your password if you’ve set one.'
    );
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it.each([
    ['cancelled (NotAllowedError)', () => auth.loginWithPasskey.mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }))],
    ['aborted (AbortError)', () => auth.loginWithPasskey.mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' }))],
    ['any other error', () => auth.loginWithPasskey.mockRejectedValue(new Error('boom'))],
    ['not signed in', () => auth.loginWithPasskey.mockResolvedValue(CODE_SENT)],
  ])('a passkey that is %s falls back silently to the code', async (_label, arrange) => {
    supportImmediate();
    auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
    arrange();
    await signInWithEmail();
    expect(auth.loginWithPasskey).toHaveBeenCalledWith(EMAIL);
    expect(auth.requestOtp).toHaveBeenCalledWith(EMAIL);
    expect(screen.getByLabelText(SIGN_IN_COPY.codeOrPasswordLabel)).toBeTruthy();
    expect(document.querySelector('p.text-red-700')).toBeNull();
  });

  it('a failed probe still requests the code', async () => {
    auth.getAvailableFirstFactors.mockRejectedValue(new TypeError('Failed to fetch'));
    await signInWithEmail();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(auth.requestOtp).toHaveBeenCalledWith(EMAIL);
  });

  it('an unknown user goes on to the code request, whose existing error is shown', async () => {
    auth.getAvailableFirstFactors.mockRejectedValue(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    auth.requestOtp.mockRejectedValue(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    await signInWithEmail();
    expect(auth.requestOtp).toHaveBeenCalledWith(EMAIL);
    expect(document.querySelector('p.text-red-700')?.textContent).toBe(
      'Account not found. Please check your details or sign up.'
    );
  });

  it('keeps the button busy for the whole sequence', async () => {
    let finishProbe: (v: string[]) => void = () => undefined;
    let finishPasskey: (v: unknown) => void = () => undefined;
    supportImmediate();
    auth.getAvailableFirstFactors.mockReturnValue(new Promise((r) => (finishProbe = r)));
    auth.loginWithPasskey.mockReturnValue(new Promise((_, reject) => (finishPasskey = reject)));
    renderEmailMode();
    await act(async () => fireEvent.click(signInButton()));
    const busy = () => screen.getByRole('button', { name: /Signing in/ }) as HTMLButtonElement;
    expect(busy().disabled).toBe(true);
    await act(async () => finishProbe(WITH_PASSKEY));
    expect(busy().disabled).toBe(true);
    await act(async () => fireEvent.click(busy()));
    await act(async () => finishPasskey(Object.assign(new Error('x'), { name: 'NotAllowedError' })));
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledTimes(1);
    expect(auth.requestOtp).toHaveBeenCalledTimes(1);
  });

  it('on localhost skips the passkey and sends the code', async () => {
    host.local = true;
    supportImmediate();
    rememberAccount(PHONE, true);
    auth.getAvailableFirstFactors.mockResolvedValue(WITH_PASSKEY);
    await signInWithEmail();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(auth.requestOtp).toHaveBeenCalledWith(EMAIL);
  });
});

describe('code step: code or password', () => {
  it('empty it offers the saved password; it shows a code and masks a password, in one box', async () => {
    await signInWithEmail();
    const box = secretBox();
    expect(box.getAttribute('autocomplete')).toBe('current-password');
    expect(box.getAttribute('inputmode')).toBeNull();
    expect(box.type).toBe('password');
    fireEvent.change(box, { target: { value: '1234' } });
    expect(secretBox().type).toBe('text');
    expect(secretBox().getAttribute('autocomplete')).toBe('one-time-code');
    fireEvent.change(box, { target: { value: '1234a' } });
    expect(secretBox()).toBe(box);
    expect(secretBox().type).toBe('password');
    expect(secretBox().value).toBe('1234a');
    fireEvent.change(box, { target: { value: '' } });
    expect(secretBox().type).toBe('password');
  });

  it('all digits go to the code check', async () => {
    await signInWithEmail();
    fireEvent.change(secretBox(), { target: { value: '123 456' } });
    const verify = screen.getByRole('button', { name: /^Verify$/ });
    expect(verify.getAttribute('data-track-value')).toBe('verify_otp');
    await act(async () => fireEvent.click(verify));
    expect(auth.confirmLogin).toHaveBeenCalledWith('123456');
    expect(auth.loginWithPassword).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('anything else goes to password sign-in with the identifier and the raw value', async () => {
    await signInWithEmail();
    fireEvent.change(secretBox(), { target: { value: ' Secret-pass1 ' } });
    const verify = screen.getByRole('button', { name: /^Verify$/ });
    expect(verify.getAttribute('data-track-value')).toBe('password');
    await act(async () => fireEvent.click(verify));
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, ' Secret-pass1 ');
    expect(auth.confirmLogin).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('empty shows an inline error', async () => {
    await signInWithEmail();
    fireEvent.change(secretBox(), { target: { value: '   ' } });
    await act(async () => fireEvent.submit(secretBox().form!));
    expect(document.querySelector('p.text-red-700')?.textContent).toBe(SIGN_IN_COPY.emptySecret);
    expect(auth.confirmLogin).not.toHaveBeenCalled();
    expect(auth.loginWithPassword).not.toHaveBeenCalled();
  });

  it('a wrong password shows the inline error; a code then needs Resend, which works', async () => {
    await signInWithEmail();
    auth.loginWithPassword.mockRejectedValueOnce(
      Object.assign(new Error('Incorrect username or password.'), { name: 'NotAuthorizedException' })
    );
    await submitSecret('Wrong-pass1!');
    expect(document.querySelector('p.text-red-700')?.textContent).toBe(SIGN_IN_COPY.wrongPassword);
    expect(useAppStore.getState().isAuthenticated).toBe(false);

    await submitSecret('123456');
    expect(auth.confirmLogin).not.toHaveBeenCalled();
    expect(document.querySelector('p.text-red-700')?.textContent).toBe(SIGN_IN_COPY.codeNeedsResend);

    const resend = screen.getByRole('button', { name: /Resend verification code/i }) as HTMLButtonElement;
    expect(resend.disabled).toBe(false);
    await act(async () => fireEvent.click(resend));
    expect(auth.requestOtp).toHaveBeenCalledTimes(2);
    await submitSecret('654321');
    expect(auth.confirmLogin).toHaveBeenCalledWith('654321');
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('a wrong code keeps the existing handling', async () => {
    await signInWithEmail();
    auth.confirmLogin.mockResolvedValueOnce(CODE_SENT);
    await submitSecret('000000');
    expect(document.querySelector('p.text-red-700')?.textContent).toBe('Invalid verification code. Please try again.');
  });

  it('"Wrong email?" goes back with the email kept, so Sign in resends to the fixed one', async () => {
    await signInWithEmail();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Wrong email?' })));
    expect(signInButton()).toBeTruthy();
    expect((screen.getByDisplayValue(EMAIL) as HTMLInputElement).value).toBe(EMAIL);
  });

  it('a phone number is shown grouped, with "Wrong number?", and kept when going back', async () => {
    auth.getAvailableFirstFactors.mockResolvedValue(['PASSWORD_SRP', 'PASSWORD']);
    render(wrap(<Login />));
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), {
      target: { value: '+919876548886' },
    });
    await act(async () => fireEvent.click(signInButton()));
    expect(auth.requestOtp).toHaveBeenCalledWith('+919876548886');
    expect(screen.getByText('Sent to +91 98765 48886')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Wrong number?' })));
    expect((screen.getByLabelText('Phone number, without the country code') as HTMLInputElement).value).toBe('98765 48886');
    await act(async () => fireEvent.click(signInButton()));
    expect(auth.requestOtp).toHaveBeenLastCalledWith('+919876548886');
  });

  it('Back returns to the identifier step', async () => {
    await signInWithEmail();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a different account/i })));
    expect(signInButton()).toBeTruthy();
  });
});

describe('forgot or set a password', () => {
  async function setNewPassword(newPassword: string) {
    renderEmailMode();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Forgot your password/i })));
    expect(auth.requestPasswordReset).toHaveBeenCalledWith(EMAIL);
    fireEvent.change(screen.getByLabelText('Verification Code'), { target: { value: '111222' } });
    fireEvent.change(screen.getByLabelText('New Password'), { target: { value: newPassword } });
    fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: newPassword } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Set Password$/ })));
  }

  it('enforces the stricter rule before calling Cognito', async () => {
    await setNewPassword('twelve-chars');
    expect(auth.confirmPasswordSet).not.toHaveBeenCalled();
    expect(document.querySelector('p.text-red-700')?.textContent).toBe('Include at least one number.');
  });

  it('signs straight in with the new password', async () => {
    await setNewPassword('New-password1');
    expect(auth.confirmPasswordSet).toHaveBeenCalledWith(EMAIL, '111222', 'New-password1');
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, 'New-password1');
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('if that sign-in fails, goes back to the identifier step with "Password set"', async () => {
    auth.loginWithPassword.mockRejectedValueOnce(new Error('nope'));
    await setNewPassword('New-password1');
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(signInButton()).toBeTruthy();
    expect(screen.getByText(/Password set\. Sign in with your new password\./)).toBeTruthy();
  });
});

describe('Sign in with Google / Apple buttons', () => {
  it.each([
    ['Google', 'signInWithGoogle', 'login.google'],
    ['Apple', 'signInWithApple', 'login.apple'],
  ] as const)('%s signs in in-page and is tracked as %s', async (label, method, trackId) => {
    auth[method].mockResolvedValue(undefined);
    const { container } = render(wrap(<Login />));
    const button = screen.getByRole('button', { name: new RegExp(`Sign in with ${label}`, 'i') });
    expect(button.getAttribute('data-track-id')).toBe(trackId);
    expect(container.querySelector(`[data-track-id="${trackId}"]`)).toBe(button);
    await act(async () => fireEvent.click(button));
    expect(auth[method]).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('an Apple account with no OneHook account shows the "not linked" error and stays signed out', async () => {
    const notLinked =
      'No OneHook account is linked to this Apple account. Sign in with your phone number, then link Apple from your profile.';
    auth.signInWithApple.mockRejectedValue(new Error(notLinked));
    render(wrap(<Login />));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Sign in with Apple/i })));
    expect(errorText()?.textContent).toBe(notLinked);
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });
});
