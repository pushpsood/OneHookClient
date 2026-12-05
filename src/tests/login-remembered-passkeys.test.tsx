// @vitest-environment jsdom
/**
 * Sign-in screen passkey shortcuts (components/auth/Login.tsx): "Continue as <name>" for the most
 * recently used remembered account (one prompt, nothing typed), the "Other accounts" switcher,
 * "Forget on this browser", "Use a different passkey" (choose the account, then sign in), failures,
 * and that the phone/OTP and other methods stay available in every state. On localhost passkeys stay
 * unavailable.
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
import { useAppStore } from '../store/app-store';
import { LOCAL_UNAVAILABLE_COPY } from '../lib/local-dev';
import { PASSKEY_SIGN_IN_COPY } from '../lib/passkey-account-picker';
import { toBase64Url } from '../lib/passkey-prf';
import { REMEMBERED_ACCOUNTS_KEY, loadRememberedAccounts, recordSignIn } from '../lib/remembered-accounts';
import { useRememberedAccountSync } from '../hooks/use-remembered-account-sync';
import type { UserProfile } from '../types';

const ASHA_HANDLE = toBase64Url(new TextEncoder().encode('asha-handle'));

const auth = {
  loginWithPasskey: vi.fn(),
  requestOtp: vi.fn(),
  getSignedInAccount: vi.fn(),
  listPasskeys: vi.fn(),
  getPasskeyUserHandle: vi.fn(),
};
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
    rawId: new Uint8Array([1]).buffer,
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

describe('Use a different passkey', () => {
  const click = async () => act(async () => fireEvent.click(screen.getByRole('button', { name: /Use a different passkey/i })));

  it('1. resolves a remembered account by its passkey user handle, then signs in (two prompts)', async () => {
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
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('user-asha');
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('2. else decodes the user handle as a Cognito username', async () => {
    rememberAsha();
    // A handle that reads as a username (not an account id, which Cognito's own handles are).
    credentialsGet.mockResolvedValue(assertion(new TextEncoder().encode('someone.else')));
    render(wrap(<Login />));
    await click();
    expect(auth.loginWithPasskey).toHaveBeenCalledWith('someone.else');
  });

  it('3. else asks for the phone number, with the note, and keeps every method', async () => {
    credentialsGet.mockResolvedValue(assertion(new Uint8Array([0xff, 0xfe, 0x80, 0x00])));
    render(wrap(<Login />));
    // Start from email mode to show it switches to the phone number.
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    await click();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe(PASSKEY_SIGN_IN_COPY.unknownAccount);
    expect(screen.getByText(/We couldn’t tell which account this passkey belongs to\./)).toBeTruthy();
    expectOtherMethodsAvailable();
  });

  it('a cancelled first prompt shows a message and never starts the Cognito sign-in', async () => {
    rememberAsha();
    credentialsGet.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    render(wrap(<Login />));
    await click();
    expect(auth.loginWithPasskey).not.toHaveBeenCalled();
    expect(screen.getByText(PASSKEY_SIGN_IN_COPY.pickerCancelled)).toBeTruthy();
    expect(continueAs('Asha')).toBeTruthy();
    expectOtherMethodsAvailable();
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
