// @vitest-environment jsdom
/**
 * Saved passwords (lib/saved-password.ts, components/auth/Login.tsx, components/onboarding/
 * OnboardingWizard.tsx): a saved password is used with the identifier the member typed, whatever id it
 * was saved under; a typed password is offered for saving after a successful sign-in or after setting
 * one; a one-time code (all digits) is never saved, never offered for saving and never sits in a
 * password field.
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
import { UiElement } from '../lib/analytics/analytics';
import { canGetSavedPassword, getSavedPassword, isSavablePassword, offerToSavePassword } from '../lib/saved-password';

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
const PASSWORD = 'Correct-horse-1';

const credentialsGet = vi.fn();
const credentialsStore = vi.fn();

/** Chromium's PasswordCredential: keeps what it was built with. */
class FakePasswordCredential {
  readonly type = 'password';
  readonly id: string;
  readonly password: string;
  readonly name?: string;
  constructor(data: { id: string; password: string; name?: string }) {
    this.id = data.id;
    this.password = data.password;
    this.name = data.name;
  }
}

/** Chrome / Edge (true) or Safari / Firefox (false: no PasswordCredential). */
function setPasswordCredential(supported: boolean) {
  if (supported) {
    Object.defineProperty(window, 'PasswordCredential', { configurable: true, writable: true, value: FakePasswordCredential });
  } else {
    delete (window as unknown as { PasswordCredential?: unknown }).PasswordCredential;
  }
}

/** What navigator.credentials.store was given, as { id, password, name }. */
const stored = () =>
  credentialsStore.mock.calls.map(([c]: [FakePasswordCredential]) => ({ id: c.id, password: c.password, name: c.name }));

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
  Object.defineProperty(navigator, 'credentials', {
    configurable: true,
    value: { get: credentialsGet, store: credentialsStore },
  });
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
  credentialsGet.mockResolvedValue(null);
  credentialsStore.mockResolvedValue(undefined);
  setPasswordCredential(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPasswordCredential(false);
});

const wrap = (node: ReactNode) => (
  <MemoryRouter>
    <ToastProvider>{node}</ToastProvider>
  </MemoryRouter>
);

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const signInButton = () => screen.getByRole('button', { name: /^Sign in$/ }) as HTMLButtonElement;
const secretBox = () => input(SIGN_IN_COPY.codeOrPasswordLabel);
const savedPasswordButton = () => screen.getByRole('button', { name: SIGN_IN_COPY.useSavedPassword }) as HTMLButtonElement;
const verify = () => act(async () => fireEvent.click(screen.getByRole('button', { name: /^Verify$/ })));
const boxMode = () => [secretBox().type, secretBox().getAttribute('autocomplete'), secretBox().name];
const CODE_MODE = ['text', 'one-time-code', 'code'];
const PASSWORD_MODE = ['password', 'current-password', 'password'];

async function toCodeStep(identifier: 'email' | 'phone') {
  render(wrap(<Login />));
  if (identifier === 'email') {
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    fireEvent.change(input('Email'), { target: { value: EMAIL } });
  } else {
    fireEvent.change(input('Phone number, without the country code'), { target: { value: PHONE } });
  }
  await act(async () => fireEvent.click(signInButton()));
  expect(auth.requestOtp).toHaveBeenCalledWith(identifier === 'email' ? EMAIL : PHONE);
}

describe('offerToSavePassword / getSavedPassword (lib/saved-password.ts)', () => {
  it('never stores a one-time code', () => {
    for (const code of ['123456', ' 123 456 ', '000000', '1234567890123456']) {
      expect(isSavablePassword(code)).toBe(false);
      offerToSavePassword(PHONE, code);
    }
    offerToSavePassword(PHONE, '');
    offerToSavePassword(PHONE, '   ');
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('stores a password as a PasswordCredential under the given id, named OneHook', () => {
    offerToSavePassword(PHONE, PASSWORD);
    expect(credentialsStore).toHaveBeenCalledTimes(1);
    expect(credentialsStore.mock.calls[0][0]).toBeInstanceOf(FakePasswordCredential);
    expect(stored()).toEqual([{ id: PHONE, password: PASSWORD, name: 'OneHook' }]);
  });

  it('stores only a value with a letter, and never for an empty id', () => {
    offerToSavePassword(PHONE, '123-456!'); // no letter
    offerToSavePassword('', PASSWORD);
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('stores only when PasswordCredential exists (not in Safari / Firefox)', () => {
    setPasswordCredential(false);
    expect(canGetSavedPassword()).toBe(false);
    offerToSavePassword(PHONE, PASSWORD);
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('is fire and forget: a failing store neither throws nor rejects', async () => {
    credentialsStore.mockRejectedValueOnce(new Error('denied'));
    expect(() => offerToSavePassword(PHONE, PASSWORD)).not.toThrow();
    credentialsStore.mockImplementationOnce(() => {
      throw new Error('sync');
    });
    expect(() => offerToSavePassword(PHONE, PASSWORD)).not.toThrow();
    await Promise.resolve();
  });

  it('getSavedPassword asks for a password with mediation required and returns it with its id', async () => {
    credentialsGet.mockResolvedValueOnce({ id: 'someone', password: PASSWORD });
    await expect(getSavedPassword()).resolves.toEqual({ id: 'someone', password: PASSWORD });
    expect(credentialsGet).toHaveBeenCalledWith({ password: true, mediation: 'required' });
    credentialsGet.mockResolvedValueOnce({ id: 'someone', password: '123456' }); // a code saved by mistake
    await expect(getSavedPassword()).resolves.toBeNull();
    credentialsGet.mockResolvedValueOnce(null);
    await expect(getSavedPassword()).resolves.toBeNull();
    credentialsGet.mockRejectedValueOnce(new Error('NotAllowedError'));
    await expect(getSavedPassword()).resolves.toBeNull();
  });
});

describe('"Use a saved password" on the code-or-password step', () => {
  it('is a tracked secondary button in the code step\u2019s form', async () => {
    await toCodeStep('phone');
    const button = savedPasswordButton();
    expect(button.type).toBe('button');
    expect(button.getAttribute('data-track-id')).toBe(UiElement.LOGIN_SAVED_PASSWORD);
    expect(button.getAttribute('data-track-id')).toBe('login.saved_password');
    expect(button.form).toBe(secretBox().form);
  });

  it('Chrome / Edge: signs in with the TYPED identifier and the chosen password, and offers to save it for that identifier', async () => {
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: 'asha.other@example.com', password: PASSWORD }));
    await toCodeStep('phone');
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(credentialsGet).toHaveBeenCalledWith({ password: true, mediation: 'required' });
    expect(auth.loginWithPassword).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPassword).toHaveBeenCalledWith(PHONE, PASSWORD);
    expect(auth.confirmLogin).not.toHaveBeenCalled();
    // Saved under another identifier of the account: offered for the typed number too.
    expect(credentialsStore).toHaveBeenCalledTimes(1);
    expect((credentialsStore.mock.calls[0][0] as { id: string }).id).toBe(PHONE);
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('Chrome / Edge: a password already saved under the typed identifier is not offered again', async () => {
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: PHONE, password: PASSWORD }));
    await toCodeStep('phone');
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(auth.loginWithPassword).toHaveBeenCalledWith(PHONE, PASSWORD);
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('Chrome / Edge: the chosen password goes in the box, masked, while it signs in', async () => {
    let finish: (value: unknown) => void = () => undefined;
    auth.loginWithPassword.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: EMAIL, password: PASSWORD }));
    await toCodeStep('email');
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(secretBox().value).toBe(PASSWORD);
    expect(boxMode()).toEqual(PASSWORD_MODE);
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, PASSWORD);
    await act(async () => finish(SIGNED_IN));
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('Chrome / Edge: a wrong saved password shows the wrong-password message', async () => {
    auth.loginWithPassword.mockRejectedValue(
      Object.assign(new Error('Incorrect username or password.'), { name: 'NotAuthorizedException' })
    );
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: 'asha', password: PASSWORD }));
    await toCodeStep('email');
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(screen.getAllByText(SIGN_IN_COPY.wrongPassword).length).toBeGreaterThan(0);
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it('Chrome / Edge: nothing chosen (null) or a failure falls back to the password field', async () => {
    await toCodeStep('email');
    credentialsGet.mockResolvedValueOnce(null);
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(boxMode()).toEqual(PASSWORD_MODE);
    expect(document.activeElement).toBe(secretBox());
    expect(auth.loginWithPassword).not.toHaveBeenCalled();

    cleanup();
    await toCodeStep('email');
    credentialsGet.mockRejectedValueOnce(Object.assign(new Error('cancelled'), { name: 'NotAllowedError' }));
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(boxMode()).toEqual(PASSWORD_MODE);
    expect(document.activeElement).toBe(secretBox());
  });

  it('Safari / Firefox (no API): switches the box to password mode and focuses it, without asking the API', async () => {
    setPasswordCredential(false);
    await toCodeStep('phone');
    expect(boxMode()).toEqual(PASSWORD_MODE); // empty: already a password field
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(boxMode()).toEqual(PASSWORD_MODE);
    expect(secretBox().value).toBe('');
    expect(document.activeElement).toBe(secretBox());
    // A filled-in password signs in with the submitted identifier. There is no store API here; the
    // browser saves from the form itself.
    fireEvent.change(secretBox(), { target: { value: PASSWORD } });
    await verify();
    expect(auth.loginWithPassword).toHaveBeenCalledWith(PHONE, PASSWORD);
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('keeps a typed code, and the code is back in a text one-time-code box before the form submits', async () => {
    setPasswordCredential(false);
    await toCodeStep('phone');
    fireEvent.change(secretBox(), { target: { value: '123456' } });
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(secretBox().value).toBe('123456');
    expect(boxMode()).toEqual(PASSWORD_MODE);

    const form = secretBox().form!;
    let modeAtSubmit: (string | null)[] = [];
    form.addEventListener('submit', () => (modeAtSubmit = boxMode()), { capture: true });
    await verify();
    expect(modeAtSubmit).toEqual(CODE_MODE);
    expect(form.querySelector('input[type="password"]')).toBeNull();
    expect(auth.confirmLogin).toHaveBeenCalledWith('123456');
    expect(auth.loginWithPassword).not.toHaveBeenCalled();
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('typing a code after switching puts the box back in code mode', async () => {
    setPasswordCredential(false);
    await toCodeStep('email');
    await act(async () => fireEvent.click(savedPasswordButton()));
    expect(boxMode()).toEqual(PASSWORD_MODE);
    fireEvent.change(secretBox(), { target: { value: '12' } });
    expect(boxMode()).toEqual(CODE_MODE);
  });
});

describe('the code box is never a password field while it holds a code', () => {
  it('has no type=password input in its form while holding digits', async () => {
    await toCodeStep('phone');
    const form = secretBox().form!;
    for (const value of ['1', '123456', ' 123 456 ']) {
      fireEvent.change(secretBox(), { target: { value } });
      expect(boxMode()).toEqual(CODE_MODE);
      expect(form.querySelectorAll('input[type="password"]')).toHaveLength(0);
    }
  });
});

describe('offering a typed password for saving after a successful sign-in', () => {
  it('code-or-password box: a typed password is stored under the submitted identifier', async () => {
    await toCodeStep('phone');
    fireEvent.change(secretBox(), { target: { value: PASSWORD } });
    await verify();
    expect(auth.loginWithPassword).toHaveBeenCalledWith(PHONE, PASSWORD);
    expect(stored()).toEqual([{ id: PHONE, password: PASSWORD, name: 'OneHook' }]);
  });

  it('code-or-password box: a code is never stored', async () => {
    await toCodeStep('email');
    fireEvent.change(secretBox(), { target: { value: ' 123 456 ' } });
    await verify();
    expect(auth.confirmLogin).toHaveBeenCalledWith('123456');
    expect(useAppStore.getState().isAuthenticated).toBe(true);
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('a wrong password is not stored', async () => {
    auth.loginWithPassword.mockRejectedValue(
      Object.assign(new Error('Incorrect username or password.'), { name: 'NotAuthorizedException' })
    );
    await toCodeStep('email');
    fireEvent.change(secretBox(), { target: { value: PASSWORD } });
    await verify();
    expect(credentialsStore).not.toHaveBeenCalled();
  });

  it('username mode: stored under the normalised username', async () => {
    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: 'Username' }));
    fireEvent.change(input('Username'), { target: { value: 'Asha' } });
    fireEvent.change(input('Password'), { target: { value: PASSWORD } });
    await act(async () => fireEvent.click(signInButton()));
    expect(auth.loginWithPassword).toHaveBeenCalledWith('asha', PASSWORD);
    expect(stored()).toEqual([{ id: 'asha', password: PASSWORD, name: 'OneHook' }]);
  });

  it('username mode with a further code (MFA): stored only once that code signs in', async () => {
    auth.loginWithPassword.mockResolvedValueOnce(MFA_CODE);
    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: 'Username' }));
    fireEvent.change(input('Username'), { target: { value: 'asha' } });
    fireEvent.change(input('Password'), { target: { value: PASSWORD } });
    await act(async () => fireEvent.click(signInButton()));
    expect(credentialsStore).not.toHaveBeenCalled();
    // An MFA step has no saved-password button: it takes a code only.
    expect(screen.queryByRole('button', { name: SIGN_IN_COPY.useSavedPassword })).toBeNull();
    fireEvent.change(input('Verification Code'), { target: { value: '654321' } });
    await verify();
    expect(auth.confirmLogin).toHaveBeenCalledWith('654321');
    expect(stored()).toEqual([{ id: 'asha', password: PASSWORD, name: 'OneHook' }]);
  });

  it('set / reset password, then sign-in: the new password is stored, the reset code is not', async () => {
    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    fireEvent.change(input('Email'), { target: { value: EMAIL } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Forgot your password/i })));
    fireEvent.change(input('Verification Code'), { target: { value: '111222' } });
    fireEvent.change(input('New Password'), { target: { value: 'New-password1!' } });
    fireEvent.change(input('Confirm Password'), { target: { value: 'New-password1!' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Set Password$/ })));
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, 'New-password1!');
    expect(stored()).toEqual([{ id: EMAIL, password: 'New-password1!', name: 'OneHook' }]);
  });

  it('nothing is stored without PasswordCredential', async () => {
    setPasswordCredential(false);
    await toCodeStep('phone');
    fireEvent.change(secretBox(), { target: { value: PASSWORD } });
    await verify();
    expect(auth.loginWithPassword).toHaveBeenCalledWith(PHONE, PASSWORD);
    expect(credentialsStore).not.toHaveBeenCalled();
  });
});

describe('onboarding set-password', () => {
  async function setPasswordInOnboarding(
    user: { phoneNumber?: string; email?: string; username?: string },
    failure?: Error
  ) {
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
    const setPassword = vi.spyOn(IdentityApi, 'setPassword');
    if (failure) setPassword.mockRejectedValue(failure);
    else setPassword.mockResolvedValue({} as never);
    render(wrap(<OnboardingWizard />));
    await waitFor(() => expect(getUser).toHaveBeenCalledWith('sub-asha'));
    await act(async () => undefined);
    const next = () => screen.getByRole('button', { name: /^(Continue|Skip photo & continue)$/ });
    await act(async () => fireEvent.click(next())); // basics
    await act(async () => fireEvent.click(next())); // photo
    await act(async () => fireEvent.click(next())); // username
    fireEvent.change(input('Password'), { target: { value: 'New-password1!' } });
    fireEvent.change(input('Confirm password'), { target: { value: 'New-password1!' } });
    await act(async () => fireEvent.click(next()));
    expect(setPassword).toHaveBeenCalledWith('New-password1!');
    return setPassword;
  }

  it('stores the new password under the phone number (E.164)', async () => {
    await setPasswordInOnboarding({ phoneNumber: PHONE, email: EMAIL, username: 'asha' });
    expect(stored()).toEqual([{ id: PHONE, password: 'New-password1!', name: 'OneHook' }]);
  });

  it('falls back to the email, then the username', async () => {
    await setPasswordInOnboarding({ email: EMAIL, username: 'asha' });
    expect(stored()).toEqual([{ id: EMAIL, password: 'New-password1!', name: 'OneHook' }]);
    cleanup();
    credentialsStore.mockClear();
    await setPasswordInOnboarding({ username: 'asha' });
    expect(stored()).toEqual([{ id: 'asha', password: 'New-password1!', name: 'OneHook' }]);
  });

  it('does not store when SetPassword fails', async () => {
    await setPasswordInOnboarding({ phoneNumber: PHONE, username: 'asha' }, new Error('boom'));
    expect(credentialsStore).not.toHaveBeenCalled();
  });
});

describe('an identifier already saved is not offered again', () => {
  it('after one save, the same identifier (written differently) is not offered again; a new password is', async () => {
    window.localStorage.removeItem('oh.savedPasswordUsernames.v1');
    const { offerToSavePassword: offer, isSavedIdentifier } = await import('../lib/saved-password');
    offer('+918130928886', 'Correct-horse-1');
    await Promise.resolve(); await Promise.resolve();
    expect(isSavedIdentifier('+91 81309 28886')).toBe(true);
    const before = credentialsStore.mock.calls.length;
    offer('+91 81309-28886', 'Correct-horse-1');
    expect(credentialsStore.mock.calls.length).toBe(before);
    offer('+918130928886', 'Brand-new-pass-2', { force: true });
    expect(credentialsStore.mock.calls.length).toBe(before + 1);
  });
});

