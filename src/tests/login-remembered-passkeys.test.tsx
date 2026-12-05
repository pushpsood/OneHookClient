// @vitest-environment jsdom
/**
 * Sign-in screen passkey shortcuts (components/auth/Login.tsx): "Continue as <name>" for the most
 * recently used remembered account (one prompt, nothing typed), the "Other accounts" switcher,
 * "Forget on this browser", "Use a Passkey" for a typed identifier (first factors first), "Use a
 * different passkey" / "Use a Passkey" with nothing typed (choose the passkey, resolve its account
 * from a remembered account or the backend, then a tap on "Continue as … with your passkey" signs
 * in), failures, and that the phone/OTP and other methods stay available in every state. On
 * localhost passkeys stay unavailable.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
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
import { Login } from '../components/auth/Login';
import * as cognitoMod from '../lib/cognito-auth';
import { IdentityApi } from '../api/identity';
import { useAppStore } from '../store/app-store';
import { LOCAL_UNAVAILABLE_COPY } from '../lib/local-dev';
import { PASSKEY_SIGN_IN_COPY } from '../lib/passkey-account-picker';
import { toBase64Url } from '../lib/passkey-prf';
import { REMEMBERED_ACCOUNTS_KEY, loadRememberedAccounts, recordSignIn } from '../lib/remembered-accounts';
import { useRememberedAccountSync } from '../hooks/use-remembered-account-sync';
import type { UserProfile } from '../types';

const ASHA_HANDLE = toBase64Url(new TextEncoder().encode('asha-handle'));
/** Cognito's passkey user handle: the account's `sub` as UTF-8 text. */
const JAMIR_SUB = 'd1d3ed5a-50d1-7029-14ba-0ded0c6cc82a';
const JAMIR_USERNAME = '7f3c9e1a0b2d4c6e8f1a3b5c7d9e0f2a4b6c8d0e1f3a5b7c9d1e3f5a7b9c1d3e';
const CREDENTIAL_ID = new Uint8Array([1, 2, 3, 4]);

const auth = {
  loginWithPasskey: vi.fn(),
  getAvailableFirstFactors: vi.fn(),
  requestOtp: vi.fn(),
  getSignedInAccount: vi.fn(),
  listPasskeys: vi.fn(),
  getPasskeyUserHandle: vi.fn(),
};
const credentialsGet = vi.fn();
const signalUnknownCredential = vi.fn();
let resolveAccount: ReturnType<typeof vi.spyOn>;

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
  Object.defineProperty(globalThis, 'PublicKeyCredential', { configurable: true, value: { signalUnknownCredential } });
  // motion measures layout with scrollTo, which jsdom does not implement.
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
});

beforeEach(() => {
  host.local = false;
  window.localStorage.clear();
  vi.clearAllMocks();
  useAppStore.setState({ isAuthenticated: false, currentUser: null });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.loginWithPasskey.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
  auth.getAvailableFirstFactors.mockResolvedValue(['PASSWORD', 'EMAIL_OTP', 'WEB_AUTHN']);
  resolveAccount = vi.spyOn(IdentityApi, 'resolvePasskeyAccount').mockResolvedValue({ signInUsername: JAMIR_USERNAME } as never);
  signalUnknownCredential.mockResolvedValue(undefined);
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

function rememberAsha(now = 3_000) {
  recordSignIn(
    {
      username: 'user-asha',
      sub: 'sub-asha',
      displayName: 'Asha',
      maskedPhone: '+91 ••••• •8886',
      hasPasskey: true,
      passkeyUserHandle: ASHA_HANDLE,
    },
    now
  );
}
function rememberOthers() {
  recordSignIn({ username: 'user-ravi', sub: 'sub-ravi', displayName: 'Ravi', maskedPhone: '+91 ••••• •1234', hasPasskey: true }, 2_000);
  recordSignIn({ username: 'user-mei', sub: 'sub-mei', displayName: 'Mei', hasPasskey: true }, 1_000);
  // No passkey: never offered as a passkey shortcut.
  recordSignIn({ username: 'user-noor', sub: 'sub-noor', displayName: 'Noor', hasPasskey: false }, 4_000);
}

const continueAs = (name: string) => screen.queryByRole('button', { name: new RegExp(`^Continue as ${name}`) });

/** Phone/OTP, the identifier modes, Google, Apple, redeem and both passkey entry points are on screen. */
function expectOtherMethodsAvailable() {
  expect(screen.getByLabelText('Phone number, without the country code')).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Sign in$/ })).toBeTruthy();
  for (const mode of ['Phone', 'Email', 'Username']) expect(screen.getByRole('button', { name: mode })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Forgot your password, or need to set one\?/i })).toBeTruthy();
  for (const name of [/Sign in with Google/i, /Sign in with Apple/i, /Redeem Invite Code/i, /Use a Passkey/i, /Use a different passkey/i]) {
    expect(screen.getByRole('button', { name })).toBeTruthy();
  }
}

function assertion(userHandle: Uint8Array | null) {
  return {
    rawId: CREDENTIAL_ID.buffer,
    response: { userHandle: userHandle ? userHandle.buffer : null, signature: new Uint8Array([7]).buffer },
  };
}

describe('saving the account after any sign-in (App hook)', () => {
  it('remembers the account when the app becomes signed in, without any secret, and takes the profile name', async () => {
    auth.getSignedInAccount.mockResolvedValue({
      username: 'user-asha',
      sub: 'sub-asha',
      phoneNumber: '+919876548886',
      name: null,
    });
    auth.listPasskeys.mockResolvedValue([{ credentialId: 'c1' }]);
    auth.getPasskeyUserHandle.mockResolvedValue({ userHandle: ASHA_HANDLE, userName: 'user-asha' });

    renderHook(() => useRememberedAccountSync());
    expect(auth.getSignedInAccount).not.toHaveBeenCalled();

    act(() => useAppStore.setState({ isAuthenticated: true }));
    await waitFor(() => expect(loadRememberedAccounts()[0]?.passkeyUserHandle).toBe(ASHA_HANDLE));
    expect(loadRememberedAccounts()[0]).toMatchObject({ username: 'user-asha', hasPasskey: true, maskedPhone: '+91 ••••• •8886' });

    act(() => useAppStore.setState({ currentUser: { id: 'sub-asha', userId: 'sub-asha', name: 'Asha' } as UserProfile }));
    await waitFor(() => expect(loadRememberedAccounts()[0]?.displayName).toBe('Asha'));
    expect(window.localStorage.getItem(REMEMBERED_ACCOUNTS_KEY)).not.toMatch(/token|password/i);
  });
});

describe('sign-in screen without remembered accounts', () => {
  it('shows no shortcut and keeps every method, plus "Use a different passkey" with the two-prompt note', () => {
    render(wrap(<Login />));
    expect(screen.queryByTestId('remembered-accounts')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Continue as/ })).toBeNull();
    expectOtherMethodsAvailable();
    const different = screen.getByRole('button', { name: /Use a different passkey/i });
    expect(different.getAttribute('aria-describedby')).toBe('different-passkey-hint');
    expect(screen.getByText(PASSKEY_SIGN_IN_COPY.twoPrompts)).toBeTruthy();
  });

  it('a remembered account without a passkey is not offered', () => {
    recordSignIn({ username: 'user-noor', sub: 'sub-noor', displayName: 'Noor', hasPasskey: false }, 1);
    render(wrap(<Login />));
    expect(continueAs('Noor')).toBeNull();
    expectOtherMethodsAvailable();
  });
});

describe('Continue as <last used account>', () => {
  it('signs in with the stored username in one passkey prompt, nothing typed', async () => {
    rememberAsha();
    render(wrap(<Login />));
    const button = continueAs('Asha');
    expect(button).toBeTruthy();
    expect(button!.textContent).toContain('+91 ••••• •8886');
    expectOtherMethodsAvailable();

    await act(async () => fireEvent.click(button!));
    expect(auth.loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-asha');
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('offers the most recently used passkey account first and the others in a switcher', async () => {
    rememberAsha(3_000);
    rememberOthers();
    render(wrap(<Login />));

    const card = screen.getByTestId('remembered-accounts');
    // Noor (used last, but no passkey) is skipped; Asha is the most recently used passkey account.
    expect(within(card).getAllByRole('button', { name: /^Continue as/ }).map((b) => b.textContent)).toEqual([
      expect.stringContaining('Continue as Asha'),
    ]);
    const toggle = screen.getByRole('button', { name: /Other accounts \(2\)/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(continueAs('Ravi')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('list', { name: 'Other accounts on this browser' });
    expect(within(list).getAllByRole('button', { name: /^Continue as/ }).map((b) => b.textContent)).toEqual([
      expect.stringContaining('Ravi'),
      expect.stringContaining('Mei'),
    ]);
    expectOtherMethodsAvailable();

    await act(async () => fireEvent.click(continueAs('Ravi')!));
    expect(auth.loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-ravi');
  });

  it('"Forget on this browser" removes the account and promotes the next one', () => {
    rememberAsha(3_000);
    rememberOthers();
    render(wrap(<Login />));

    fireEvent.click(screen.getByRole('button', { name: 'Forget Asha on this browser' }));
    expect(loadRememberedAccounts().map((a) => a.sub)).toEqual(['sub-noor', 'sub-ravi', 'sub-mei']);
    expect(continueAs('Asha')).toBeNull();
    expect(continueAs('Ravi')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Other accounts \(1\)/ })).toBeTruthy();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Forget Ravi on this browser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Forget Mei on this browser' }));
    expect(screen.queryByTestId('remembered-accounts')).toBeNull();
    expectOtherMethodsAvailable();
  });

  it('a cancelled or no-longer-valid passkey shows the error and keeps every other option', async () => {
    rememberAsha();
    render(wrap(<Login />));
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasskeyAuthenticationCanceled' }));
    await act(async () => fireEvent.click(continueAs('Asha')!));
    expect(screen.getByText(PASSKEY_SIGN_IN_COPY.cancelled)).toBeTruthy();
    expect(continueAs('Asha')).toBeTruthy();
    expectOtherMethodsAvailable();
    expect(useAppStore.getState().isAuthenticated).toBe(false);

    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('Incorrect'), { name: 'NotAuthorizedException' }));
    await act(async () => fireEvent.click(continueAs('Asha')!));
    expect(screen.getAllByText(PASSKEY_SIGN_IN_COPY.rejected).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Forget this account on this browser' })).toBeNull();
    expectOtherMethodsAvailable();

    // Cognito offers no passkey challenge any more.
    auth.loginWithPasskey.mockResolvedValueOnce({ isSignedIn: false, nextStep: { signInStep: 'CONTINUE_SIGN_IN_WITH_FIRST_FACTOR_SELECTION' } });
    await act(async () => fireEvent.click(continueAs('Asha')!));
    expect(screen.getByText(PASSKEY_SIGN_IN_COPY.noPasskey)).toBeTruthy();
    expectOtherMethodsAvailable();
  });

  it('when Cognito says the user does not exist, offers to forget that remembered account', async () => {
    rememberAsha();
    render(wrap(<Login />));
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    await act(async () => fireEvent.click(continueAs('Asha')!));
    expect(screen.getAllByText(PASSKEY_SIGN_IN_COPY.notFound).length).toBeGreaterThan(0);
    expectOtherMethodsAvailable();

    fireEvent.click(screen.getByRole('button', { name: 'Forget this account on this browser' }));
    expect(loadRememberedAccounts()).toEqual([]);
    expect(continueAs('Asha')).toBeNull();
    expect(screen.queryByText(PASSKEY_SIGN_IN_COPY.notFound, { selector: 'p.text-red-700' })).toBeNull();
    expectOtherMethodsAvailable();
  });
});

describe('Use a Passkey with an identifier in the box', () => {
  const usePasskey = async () => act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a Passkey/i })));
  const typeIn = (tab: 'Email' | 'Username', value: string) => {
    fireEvent.click(screen.getByRole('button', { name: tab }));
    fireEvent.change(screen.getByLabelText(tab), { target: { value } });
  };

  it('a phone number with WEB_AUTHN: first factors, then the passkey sign-in for that number', async () => {
    render(wrap(<Login />));
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: '2025550123' } });
    await usePasskey();
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledWith('+12025550123');
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('+12025550123');
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('without WEB_AUTHN: an inline note and no passkey prompt', async () => {
    auth.getAvailableFirstFactors.mockResolvedValue(['PASSWORD', 'EMAIL_OTP']);
    render(wrap(<Login />));
    typeIn('Email', 'asha@onehook.club');
    await usePasskey();
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledWith('asha@onehook.club');
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(
      'No passkey for this account. Tap Sign in for a code, or use your password.'
    );
    expect(screen.getByRole('button', { name: /^Sign in$/ })).toBeTruthy();
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it('honours the username tab', async () => {
    render(wrap(<Login />));
    typeIn('Username', 'Asha.Rao');
    await usePasskey();
    expect(auth.getAvailableFirstFactors).toHaveBeenCalledWith('asha.rao');
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('asha.rao');
    expect(credentialsGet).not.toHaveBeenCalled();
  });

  it('an incomplete identifier says what to fix and starts nothing', async () => {
    render(wrap(<Login />));
    typeIn('Email', 'asha@');
    await usePasskey();
    expect(screen.getByText('Check your email address and try again.')).toBeTruthy();
    expect(auth.getAvailableFirstFactors).not.toHaveBeenCalled();
    expect(credentialsGet).not.toHaveBeenCalled();
  });

  it('a cancelled prompt shows nothing; any other failure shows its message', async () => {
    render(wrap(<Login />));
    typeIn('Email', 'asha@onehook.club');
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasskeyAuthenticationCanceled' }));
    await usePasskey();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('p.text-red-700')).toBeNull();

    auth.loginWithPasskey.mockRejectedValueOnce(new Error('Network down'));
    await usePasskey();
    expect(screen.getAllByText('Network down').length).toBeGreaterThan(0);

    auth.getAvailableFirstFactors.mockRejectedValueOnce(new Error('Too many requests'));
    await usePasskey();
    expect(screen.getAllByText('Too many requests').length).toBeGreaterThan(0);
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });
});

describe('Use a different passkey / Use a Passkey with nothing typed', () => {
  const click = async () => act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a different passkey/i })));
  const gesture = (label: string) =>
    screen.findByRole('button', { name: label ? `Continue as ${label} with your passkey` : 'Continue with your passkey' }, { timeout: 3000 });
  const redError = () => document.querySelector('p.text-red-700');
  const tap = async (button: HTMLElement) => act(async () => fireEvent.click(button));

  it('1. a remembered account (by user handle): no backend call, then a tap signs in with its username', async () => {
    rememberAsha();
    rememberOthers();
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode('asha-handle')));
    render(wrap(<Login />));
    await click();
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    expect(credentialsGet.mock.calls[0][0].publicKey).toMatchObject({
      rpId: 'onehook.club',
      userVerification: 'required',
      allowCredentials: [],
    });
    expect(resolveAccount).not.toHaveBeenCalled();
    // The sign-in prompt waits for a tap (Safari needs a fresh user gesture for it).
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();

    await tap(await gesture('+91 ••••• •8886'));
    expect(auth.loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-asha');
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it("1b. a remembered account matched by Cognito's handle (its sub) gets that handle recorded", async () => {
    recordSignIn({ username: 'user-jamir', sub: JAMIR_SUB, maskedPhone: '+91 ••••• •4242', hasPasskey: true }, 1_000);
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    render(wrap(<Login />));
    await click();
    await tap(await gesture('+91 ••••• •4242'));
    expect(resolveAccount).not.toHaveBeenCalled();
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-jamir');
    expect(loadRememberedAccounts()[0]).toMatchObject({
      sub: JAMIR_SUB,
      passkeyUserHandle: toBase64Url(new TextEncoder().encode(JAMIR_SUB)),
    });
  });

  it('2. "Use a Passkey" with nothing typed: the backend maps the sub to the username, then the tap signs in and the account is remembered', async () => {
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    render(wrap(<Login />));
    const started = Date.now();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a Passkey/i })));
    expect(auth.getAvailableFirstFactors).not.toHaveBeenCalled();
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    expect(resolveAccount).toHaveBeenCalledWith(JAMIR_SUB);

    const button = await gesture('');
    // Offered no sooner than the gap after the first prompt.
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    expect(button.getAttribute('data-track-id')).toBe('login.passkey');
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(button));
    expect(auth.loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith(JAMIR_USERNAME);
    expect(useAppStore.getState().isAuthenticated).toBe(true);
    expect(loadRememberedAccounts()[0]).toMatchObject({
      username: JAMIR_USERNAME,
      sub: JAMIR_SUB,
      hasPasskey: true,
      passkeyUserHandle: toBase64Url(new TextEncoder().encode(JAMIR_SUB)),
    });
  });

  it('a deleted account (404): signals the unknown credential, shows the message and never signs in', async () => {
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    resolveAccount.mockRejectedValue(Object.assign(new Error('UnknownError'), { $metadata: { httpStatusCode: 404 } }));
    render(wrap(<Login />));
    await click();
    expect(signalUnknownCredential).toHaveBeenCalledWith({ rpId: 'onehook.club', credentialId: toBase64Url(CREDENTIAL_ID) });
    expect(redError()?.textContent).toBe(PASSKEY_SIGN_IN_COPY.deletedAccount);
    expect(PASSKEY_SIGN_IN_COPY.deletedAccount).toBe(
      'This passkey belongs to a OneHook account that no longer exists. Sign in another way.'
    );
    expect(screen.queryByRole('button', { name: /with your passkey$/ })).toBeNull();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expectOtherMethodsAvailable();
  });

  it('any other lookup failure shows its message', async () => {
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    resolveAccount.mockRejectedValue(
      Object.assign(new Error('UnknownError'), { error: 'Service unavailable', $metadata: { httpStatusCode: 503 } })
    );
    render(wrap(<Login />));
    await click();
    expect(redError()?.textContent).toBe('Service unavailable');
    expect(signalUnknownCredential).not.toHaveBeenCalled();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
  });

  it('3. a handle that is no account id asks for the phone number, with the note, and keeps every method', async () => {
    credentialsGet.mockResolvedValue(assertion(new Uint8Array([0xff, 0xfe, 0x80, 0x00])));
    render(wrap(<Login />));
    // Start from email mode to show it switches to the phone number.
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    await click();
    expect(resolveAccount).not.toHaveBeenCalled();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(PASSKEY_SIGN_IN_COPY.unknownAccount);
    expect(screen.getByText(/We couldn’t tell which account this passkey belongs to\./)).toBeTruthy();
    expectOtherMethodsAvailable();
  });

  it('a cancelled first prompt shows nothing and never starts the Cognito sign-in', async () => {
    rememberAsha();
    credentialsGet.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    render(wrap(<Login />));
    await click();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(resolveAccount).not.toHaveBeenCalled();
    expect(redError()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(continueAs('Asha')).toBeTruthy();
    expectOtherMethodsAvailable();
  });

  it('a cancelled sign-in prompt shows nothing and keeps the tap to try again; another failure shows its message', async () => {
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    render(wrap(<Login />));
    await click();
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasskeyAuthenticationCanceled' }));
    await tap(await gesture(''));
    expect(auth.loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(redError()).toBeNull();
    expect(useAppStore.getState().isAuthenticated).toBe(false);

    auth.loginWithPasskey.mockRejectedValueOnce(new Error('Something broke'));
    await tap(await gesture(''));
    expect(redError()?.textContent).toBe('Something broke');
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it('a failing first prompt (not a cancel) shows its message', async () => {
    credentialsGet.mockRejectedValue(Object.assign(new Error('The operation is insecure.'), { name: 'SecurityError' }));
    render(wrap(<Login />));
    await click();
    expect(redError()?.textContent).toBe('The operation is insecure.');
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
  });
});

describe('localhost', () => {
  it('passkeys stay unavailable: no Continue as shortcut, both passkey buttons explain why', () => {
    host.local = true;
    rememberAsha();
    render(wrap(<Login />));
    expect(continueAs('Asha')).toBeNull();
    for (const name of [/Use a Passkey/i, /Use a different passkey/i]) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.textContent).toContain('Not available locally');
      fireEvent.click(button);
    }
    const tooltips = screen.getAllByRole('tooltip').map((t) => t.textContent ?? '');
    expect(tooltips.filter((t) => t.includes(LOCAL_UNAVAILABLE_COPY.passkey.why))).toHaveLength(2);
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Sign in$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sign in with Google/i })).toBeTruthy();
  });
});
