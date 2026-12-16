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
import { Login, displayIdentifier } from '../components/auth/Login';
import * as cognitoMod from '../lib/cognito-auth';
import { IdentityApi } from '../api/identity';
import { useAppStore } from '../store/app-store';
import { LOCAL_UNAVAILABLE_COPY } from '../lib/local-dev';
import { PASSKEY_SIGN_IN_COPY } from '../lib/passkey-account-picker';
import { toBase64Url } from '../lib/passkey-blob';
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
  resolveAccount = vi.spyOn(IdentityApi, 'resolvePasskeyAccount').mockResolvedValue({ signInUsername: JAMIR_USERNAME } as never);
  signalUnknownCredential.mockResolvedValue(undefined);
});

afterEach(() => {
  // Back to jsdom's own user agent (some tests pretend to be Chrome or Safari).
  delete (navigator as { userAgent?: string }).userAgent;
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

  it('the trash icon hides the shortcut only: the account stays known to sign-in, and comes back after signing in', async () => {
    rememberAsha(3_000);
    rememberOthers();
    render(wrap(<Login />));

    const trash = screen.getByRole('button', { name: 'Forget Asha on this browser' });
    expect(trash.getAttribute('title')).toBe('Forget Asha on this browser');
    expect(trash.textContent).toBe('');
    fireEvent.click(trash);
    expect(continueAs('Asha')).toBeNull();
    expect(continueAs('Ravi')).toBeTruthy();
    // Still known: a passkey picked from a list resolves to it with no backend call.
    const asha = loadRememberedAccounts().find((a) => a.sub === 'sub-asha');
    expect(asha).toMatchObject({ hasPasskey: true, hiddenFromSignIn: true });
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode('asha-handle')));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a different passkey/i })));
    await waitFor(() => expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-asha'), { timeout: 3000 });
    expect(resolveAccount).not.toHaveBeenCalled();
    // Signing in to it again brings the shortcut back.
    await waitFor(() => expect(loadRememberedAccounts().find((a) => a.sub === 'sub-asha')?.hiddenFromSignIn).toBe(false));
  });

  it('forgetting every shortcut leaves the other methods', () => {
    rememberAsha(3_000);
    rememberOthers();
    render(wrap(<Login />));
    for (const name of ['Asha', 'Ravi', 'Mei']) {
      fireEvent.click(screen.getByRole('button', { name: `Forget ${name} on this browser` }));
    }
    expect(screen.queryByTestId('remembered-accounts')).toBeNull();
    expect(loadRememberedAccounts()).toHaveLength(4);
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

/** The browser's "cancelled" answer, after a person could have seen the sheet (not instant). */
const cancelLater = () =>
  new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })), 450));
/** A NotAllowedError straight away: the browser showed nothing (Safari wants a tap). */
const refuseNow = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
const OTHER_CREDENTIAL = new Uint8Array([5, 5, 5]);

describe('Use a Passkey with an identifier in the box', () => {
  const usePasskey = async () => act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a Passkey/i })));
  const typeIn = (tab: 'Email' | 'Username', value: string) => {
    fireEvent.click(screen.getByRole('button', { name: tab }));
    fireEvent.change(screen.getByLabelText(tab), { target: { value } });
  };

  // Cognito offered no passkey step for what was typed (no passkey on that account, or no account).
  const NO_PASSKEY_STEP = { isSignedIn: false, nextStep: { signInStep: 'CONTINUE_SIGN_IN_WITH_FIRST_FACTOR_SELECTION' } };

  it('a phone number: no first-factor probe, straight to the passkey sign-in for that number', async () => {
    render(wrap(<Login />));
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: '9876543210' } });
    await usePasskey();
    // The field opens on India (+91): codes only go to Indian numbers.
    expect(auth.loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('+919876543210');
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('a typed number of an account remembered here signs in as its Cognito username', async () => {
    recordSignIn({ username: JAMIR_USERNAME, sub: JAMIR_SUB, maskedPhone: '+91 ••••• •4242', hasPasskey: true }, 1_000);
    render(wrap(<Login />));
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: '+919876544242' } });
    await usePasskey();
    expect(auth.loginWithPasskey).toHaveBeenCalledWith(JAMIR_USERNAME);
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('shows who the passkey is for under the button, live', () => {
    render(wrap(<Login />));
    const forWhom = () => screen.getByTestId('passkey-for').textContent;
    expect(forWhom()).toBe(PASSKEY_SIGN_IN_COPY.anyPasskey);
    fireEvent.change(screen.getByLabelText('Phone number, without the country code'), { target: { value: '+918130928886' } });
    expect(forWhom()).toBe(displayIdentifier('+918130928886'));
    typeIn('Email', 'asha@onehook.club');
    expect(forWhom()).toBe('asha@onehook.club');
    typeIn('Username', 'Asha.Rao');
    expect(forWhom()).toBe('asha.rao');
  });

  it('no passkey step and no OneHook passkey known here: an inline note and no device prompt', async () => {
    auth.loginWithPasskey.mockResolvedValue(NO_PASSKEY_STEP);
    render(wrap(<Login />));
    typeIn('Email', 'asha@onehook.club');
    await usePasskey();
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('asha@onehook.club');
    expect(credentialsGet).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(
      'No passkey for this account. Tap Sign in for a code, or use your password.'
    );
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });

  it('no passkey step: the passkeys on this device are offered under a headline; picking one signs in to it', async () => {
    rememberAsha();
    auth.loginWithPasskey.mockResolvedValueOnce(NO_PASSKEY_STEP);
    let shownHeadline = '';
    credentialsGet.mockImplementation(async () => {
      shownHeadline = screen.getByRole('status').textContent ?? '';
      return assertion(new TextEncoder().encode('asha-handle'));
    });
    render(wrap(<Login />));
    typeIn('Email', 'ravi@onehook.club');
    await usePasskey();
    await waitFor(() => expect(credentialsGet).toHaveBeenCalled(), { timeout: 3000 });
    expect(shownHeadline).toBe(PASSKEY_SIGN_IN_COPY.noPasskeyHere('ravi@onehook.club'));
    expect(credentialsGet.mock.calls[0][0].publicKey.allowCredentials).toEqual([]);
    await waitFor(() => expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-asha'), { timeout: 3000 });
    expect(useAppStore.getState().isAuthenticated).toBe(true);
    expect(auth.requestOtp).not.toHaveBeenCalled();
  });

  it('the account\u2019s passkey cancelled: the device list (headline); cancelled again: back, no code, no message', async () => {
    rememberAsha();
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasskeyAuthenticationCanceled' }));
    credentialsGet.mockImplementation(cancelLater);
    render(wrap(<Login />));
    typeIn('Email', 'ravi@onehook.club');
    await usePasskey();
    await waitFor(() => expect(credentialsGet).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull(), { timeout: 3000 });
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    expect(auth.requestOtp).not.toHaveBeenCalled();
    expect(document.querySelector('p.text-red-700')).toBeNull();
    expect(screen.queryByTestId('passkey-step')).toBeNull();
    // Back on the sign-in screen, the email still typed.
    expect(screen.getByRole('button', { name: /^Sign in$/ })).toBeTruthy();
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ravi@onehook.club');
  });

  it('honours the username tab', async () => {
    render(wrap(<Login />));
    typeIn('Username', 'Asha.Rao');
    await usePasskey();
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('asha.rao');
    expect(credentialsGet).not.toHaveBeenCalled();
  });

  it('an incomplete identifier says what to fix and starts nothing', async () => {
    render(wrap(<Login />));
    typeIn('Email', 'asha@');
    await usePasskey();
    expect(screen.getByText('Check your email address and try again.')).toBeTruthy();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(credentialsGet).not.toHaveBeenCalled();
  });

  it('a cancelled prompt shows nothing; any other failure shows its message', async () => {
    render(wrap(<Login />));
    typeIn('Email', 'asha@onehook.club');
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasskeyAuthenticationCanceled' }));
    await usePasskey();
    expect(document.querySelector('p.text-red-700')).toBeNull();

    auth.loginWithPasskey.mockRejectedValueOnce(new Error('Network down'));
    await usePasskey();
    expect(screen.getAllByText('Network down').length).toBeGreaterThan(0);
    expect(useAppStore.getState().isAuthenticated).toBe(false);
  });
});

describe('Use a different passkey / Use a Passkey with nothing typed', () => {
  const click = async () => act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a different passkey/i })));
  const redError = () => document.querySelector('p.text-red-700');
  const signedInAs = (username: string) =>
    waitFor(() => expect(auth.loginWithPasskey).toHaveBeenCalledWith(username), { timeout: 3000 });

  it('1. a remembered account (by user handle): no backend call, signs in straight away, no extra tap', async () => {
    rememberAsha();
    rememberOthers();
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode('asha-handle')));
    render(wrap(<Login />));
    await click();
    expect(credentialsGet.mock.calls[0][0].publicKey).toMatchObject({
      rpId: 'onehook.club',
      userVerification: 'required',
      allowCredentials: [],
    });
    expect(resolveAccount).not.toHaveBeenCalled();
    await signedInAs('user-asha');
    expect(screen.queryByTestId('passkey-step')).toBeNull();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it("1b. a remembered account matched by Cognito's handle (its sub) gets that handle recorded", async () => {
    recordSignIn({ username: 'user-jamir', sub: JAMIR_SUB, maskedPhone: '+91 ••••• •4242', hasPasskey: true }, 1_000);
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    render(wrap(<Login />));
    await click();
    await signedInAs('user-jamir');
    expect(resolveAccount).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(loadRememberedAccounts()[0]).toMatchObject({
        sub: JAMIR_SUB,
        passkeyUserHandle: toBase64Url(new TextEncoder().encode(JAMIR_SUB)),
      })
    );
  });

  it('2. "Use a Passkey" with nothing typed: the backend maps the sub; the sign-in asks for that passkey only', async () => {
    credentialsGet
      .mockResolvedValueOnce(assertion(new TextEncoder().encode(JAMIR_SUB)))
      .mockResolvedValueOnce({ type: 'public-key' });
    auth.loginWithPasskey.mockImplementation(async () => {
      await navigator.credentials.get({
        publicKey: {
          challenge: new Uint8Array([1]),
          rpId: 'onehook.club',
          allowCredentials: [
            { type: 'public-key', id: OTHER_CREDENTIAL },
            { type: 'public-key', id: CREDENTIAL_ID },
          ],
        },
      });
      return { isSignedIn: true, nextStep: { signInStep: 'DONE' } };
    });
    render(wrap(<Login />));
    const started = Date.now();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a Passkey/i })));
    expect(resolveAccount).toHaveBeenCalledWith(JAMIR_SUB);
    await signedInAs(JAMIR_USERNAME);
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    const second = credentialsGet.mock.calls[1][0].publicKey.allowCredentials;
    expect(second).toHaveLength(1);
    expect(Array.from(second[0].id as Uint8Array)).toEqual(Array.from(CREDENTIAL_ID));
    expect(navigator.credentials.get).toBe(credentialsGet);
    await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
    expect(loadRememberedAccounts()[0]).toMatchObject({
      username: JAMIR_USERNAME,
      sub: JAMIR_SUB,
      hasPasskey: true,
      passkeyUserHandle: toBase64Url(new TextEncoder().encode(JAMIR_SUB)),
    });
  });

  it('a sign-in prompt the browser won\u2019t open by itself gets "Confirm with your passkey"', async () => {
    credentialsGet
      .mockResolvedValueOnce(assertion(new TextEncoder().encode(JAMIR_SUB)))
      .mockImplementationOnce(refuseNow)
      .mockResolvedValueOnce({ type: 'public-key' });
    auth.loginWithPasskey.mockImplementation(async () => {
      try {
        await navigator.credentials.get({ publicKey: { challenge: new Uint8Array([1]), allowCredentials: [] } });
      } catch {
        throw Object.assign(new Error('cancelled'), { name: 'PasskeyAuthenticationCanceled' });
      }
      return { isSignedIn: true, nextStep: { signInStep: 'DONE' } };
    });
    render(wrap(<Login />));
    await click();
    const confirm = await screen.findByRole('button', { name: PASSKEY_SIGN_IN_COPY.confirmWithPasskey }, { timeout: 3000 });
    expect(confirm.getAttribute('data-track-id')).toBe('login.passkey');
    await act(async () => fireEvent.click(confirm));
    await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
    expect(screen.queryByText(/with your passkey$/)).toBeNull();
  });

  it('a deleted account (404): signals the unknown credential, shows the message and never signs in', async () => {
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    resolveAccount.mockRejectedValue(Object.assign(new Error('UnknownError'), { $metadata: { httpStatusCode: 404 } }));
    render(wrap(<Login />));
    await click();
    expect(signalUnknownCredential).toHaveBeenCalledWith({ rpId: 'onehook.club', credentialId: toBase64Url(CREDENTIAL_ID) });
    expect(redError()?.textContent).toBe(PASSKEY_SIGN_IN_COPY.deletedAccount);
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
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    await click();
    expect(resolveAccount).not.toHaveBeenCalled();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(PASSKEY_SIGN_IN_COPY.unknownAccount);
    expectOtherMethodsAvailable();
  });

  const browserIs = (userAgent: string) =>
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => userAgent });
  const CHROME = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const SAFARI = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15';

  it('Safari: list cancelled does not reopen the same list; it says where its QR option is', async () => {
    browserIs(SAFARI);
    rememberAsha();
    credentialsGet.mockImplementation(cancelLater);
    render(wrap(<Login />));
    await click();
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(PASSKEY_SIGN_IN_COPY.qrInPasskeyWindow), {
      timeout: 3000,
    });
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    expect(redError()).toBeNull();
  });

  it('Chrome: list cancelled: the QR step for a phone or tablet; cancelled again: back, no message', async () => {
    browserIs(CHROME);
    rememberAsha();
    credentialsGet.mockImplementation(cancelLater);
    render(wrap(<Login />));
    await click();
    await waitFor(() => expect(credentialsGet).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(credentialsGet.mock.calls[1][0].publicKey.hints).toEqual(['hybrid']);
    await waitFor(() => expect(screen.getByRole('button', { name: /Use a different passkey/i })).not.toHaveProperty('disabled', true), {
      timeout: 4000,
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(credentialsGet).toHaveBeenCalledTimes(2);
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(redError()).toBeNull();
    expect(screen.queryByTestId('passkey-step')).toBeNull();
    expect(continueAs('Asha')).toBeTruthy();
  }, 10_000);

  it('a list the browser won\u2019t open by itself gets "Show passkeys on this device"', async () => {
    credentialsGet.mockImplementationOnce(refuseNow).mockResolvedValueOnce(assertion(new TextEncoder().encode(JAMIR_SUB)));
    render(wrap(<Login />));
    await click();
    const show = await screen.findByRole('button', { name: PASSKEY_SIGN_IN_COPY.showDevicePasskeys });
    await act(async () => fireEvent.click(show));
    await signedInAs(JAMIR_USERNAME);
  });

  it('a cancelled sign-in prompt goes back with no message; another failure shows its message', async () => {
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode(JAMIR_SUB)));
    auth.loginWithPasskey.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'PasskeyAuthenticationCanceled' }));
    render(wrap(<Login />));
    await click();
    await signedInAs(JAMIR_USERNAME);
    await waitFor(() => expect(screen.getByRole('button', { name: /Use a different passkey/i })).toHaveProperty('disabled', false));
    expect(redError()).toBeNull();
    expect(useAppStore.getState().isAuthenticated).toBe(false);

    auth.loginWithPasskey.mockRejectedValueOnce(new Error('Something broke'));
    await click();
    await waitFor(() => expect(redError()?.textContent).toBe('Something broke'), { timeout: 3000 });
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
