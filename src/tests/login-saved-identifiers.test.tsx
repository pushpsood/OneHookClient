// @vitest-environment jsdom
/**
 * Saved sign-in suggestions on the first sign-in step (components/auth/Login.tsx, lib/saved-password.ts):
 * the identifiers this browser has a saved OneHook password for are offered as chips under the
 * identifier box, filtered by the selected tab (phone numbers, emails or usernames), at most three,
 * most recent first. A chip fills and focuses the box. In Chrome / Edge (PasswordCredential) a
 * "Saved passwords" chip opens the browser's chooser and signs in with the picked identifier and
 * password, on that identifier's tab.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

vi.mock('../lib/local-dev', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/local-dev')>();
  return { ...actual, isLocalDevHost: (hostname?: string) => (hostname === undefined ? false : actual.isLocalDevHost(hostname)) };
});

import { ToastProvider } from '../components/common/Toast';
import { Login, SIGN_IN_COPY, displayIdentifier } from '../components/auth/Login';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { UiElement } from '../lib/analytics/analytics';
import { identifierKind, isSavedIdentifier, noteSavedIdentifier, savedIdentifiers } from '../lib/saved-password';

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
const KEY = 'oh.savedPasswordUsernames.v1';
const PHONE = '+918130928886';
const US_PHONE = '+14155550123';
const EMAIL = 'asha@onehook.club';
const PASSWORD = 'Correct-horse-1';

const credentialsGet = vi.fn();
const credentialsStore = vi.fn();

class FakePasswordCredential {
  readonly type = 'password';
  readonly id: string;
  readonly password: string;
  constructor(data: { id: string; password: string }) {
    this.id = data.id;
    this.password = data.password;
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

/** Stores the known identifiers as lib/saved-password.ts does (most recent first). */
const knownIds = (ids: string[]) => window.localStorage.setItem(KEY, JSON.stringify(ids));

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
  auth.logout.mockResolvedValue(undefined);
  credentialsGet.mockResolvedValue(null);
  credentialsStore.mockResolvedValue(undefined);
  setPasswordCredential(false);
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
const phoneBox = () => input('Phone number, without the country code');
const chipRow = () => screen.queryByTestId('saved-identifiers');
const chipTexts = () => within(chipRow()!).getAllByRole('button').map((b) => b.textContent);
const tab = (name: 'Phone' | 'Email' | 'Username') => screen.getByRole('button', { name });
const savedPasswordsChip = () => screen.queryByRole('button', { name: SIGN_IN_COPY.savedPasswordsChip });

describe('identifierKind / savedIdentifiers (lib/saved-password.ts)', () => {
  it('classifies phone numbers (digits, optional leading +), emails (@) and usernames (the rest)', () => {
    for (const id of [PHONE, '8130928886', '+91 81309 28886', '+1 (415) 555-0123', '0044.20.7946']) {
      expect(identifierKind(id)).toBe('phone');
    }
    for (const id of [EMAIL, 'Asha@OneHook.Club', ' a@b ', '+91@x.io']) expect(identifierKind(id)).toBe('email');
    for (const id of ['asha', 'asha99', 'Asha_K', '+91abc', '91+81', 'a.b']) expect(identifierKind(id)).toBe('username');
  });

  it('keeps identifiers most recent first, de-duplicated and normalised', () => {
    noteSavedIdentifier('asha');
    noteSavedIdentifier('+91 81309 28886');
    noteSavedIdentifier(EMAIL);
    expect(savedIdentifiers()).toEqual([EMAIL, PHONE, 'asha']);
    noteSavedIdentifier('ASHA');
    expect(savedIdentifiers()).toEqual(['asha', EMAIL, PHONE]);
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual(['asha', EMAIL, PHONE]);
  });

  it('reads the older sorted array (and ignores junk in it)', () => {
    window.localStorage.setItem(KEY, JSON.stringify([PHONE, 'asha', EMAIL, 'asha', 7, null]));
    expect(savedIdentifiers()).toEqual([PHONE, 'asha', EMAIL]);
    expect(isSavedIdentifier('+91 81309-28886')).toBe(true);
    window.localStorage.setItem(KEY, '{"not":"a list"}');
    expect(savedIdentifiers()).toEqual([]);
    window.localStorage.setItem(KEY, 'not json');
    expect(savedIdentifiers()).toEqual([]);
  });
});

describe('saved identifier chips on the first step', () => {
  beforeEach(() => knownIds([PHONE, EMAIL, 'asha', US_PHONE, 'bob@example.com', 'carol']));

  it('Phone tab shows phone numbers only, formatted like the input, and each chip is tracked', () => {
    render(wrap(<Login />));
    expect(chipTexts()).toEqual(['+91 81309 28886', displayIdentifier(US_PHONE)]);
    for (const chip of within(chipRow()!).getAllByRole('button')) {
      expect(chip.getAttribute('data-track-id')).toBe(UiElement.LOGIN_SAVED_IDENTIFIER);
      expect(chip.getAttribute('data-track-id')).toBe('login.saved_identifier');
      expect((chip as HTMLButtonElement).type).toBe('button');
    }
  });

  it('Email tab shows emails only; Username tab shows usernames only', () => {
    render(wrap(<Login />));
    fireEvent.click(tab('Email'));
    expect(chipTexts()).toEqual([EMAIL, 'bob@example.com']);
    fireEvent.click(tab('Username'));
    expect(chipTexts()).toEqual(['asha', 'carol']);
  });

  it('shows at most three, most recent first', () => {
    knownIds(['d@x.io', 'c@x.io', 'b@x.io', 'a@x.io']);
    render(wrap(<Login />));
    fireEvent.click(tab('Email'));
    expect(chipTexts()).toEqual(['d@x.io', 'c@x.io', 'b@x.io']);
  });

  it('keeps the browser autocomplete tokens on the boxes', () => {
    render(wrap(<Login />));
    expect(phoneBox().getAttribute('autocomplete')).toBe('tel-national');
    fireEvent.click(tab('Email'));
    expect(input('Email').getAttribute('autocomplete')).toBe('email');
    fireEvent.click(tab('Username'));
    expect(input('Username').getAttribute('autocomplete')).toBe('username webauthn');
  });

  it('a phone chip fills the phone box with that number, focuses it and signs in with it', async () => {
    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: '+91 81309 28886' }));
    expect(phoneBox().value.replace(/\D/g, '')).toBe('8130928886');
    expect(screen.getByRole('button', { name: /^Country: .*\+91$/ })).toBeTruthy();
    expect(document.activeElement).toBe(phoneBox());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Sign in$/ })));
    expect(auth.requestOtp).toHaveBeenCalledWith(PHONE);
  });

  it('a phone chip replaces a number already typed, also for another country', () => {
    render(wrap(<Login />));
    fireEvent.change(phoneBox(), { target: { value: '+919999999999' } });
    fireEvent.click(screen.getByRole('button', { name: displayIdentifier(US_PHONE) }));
    expect(phoneBox().value.replace(/\D/g, '')).toBe('4155550123');
    expect(screen.getByRole('button', { name: /^Country: .*\+1$/ })).toBeTruthy();
  });

  it('an email or username chip fills and focuses the box', () => {
    render(wrap(<Login />));
    fireEvent.click(tab('Email'));
    fireEvent.click(screen.getByRole('button', { name: 'bob@example.com' }));
    expect(input('Email').value).toBe('bob@example.com');
    expect(document.activeElement).toBe(input('Email'));

    fireEvent.click(tab('Username'));
    fireEvent.click(screen.getByRole('button', { name: 'carol' }));
    expect(input('Username').value).toBe('carol');
    expect(document.activeElement).toBe(input('Username'));
    expect(auth.loginWithPassword).not.toHaveBeenCalled();
  });
});

describe('no saved identifier for the tab: no chip row', () => {
  it('nothing known at all', () => {
    render(wrap(<Login />));
    for (const name of ['Phone', 'Email', 'Username'] as const) {
      fireEvent.click(tab(name));
      expect(chipRow()).toBeNull();
    }
  });

  it('only emails known: no row on Phone or Username, even with PasswordCredential', () => {
    setPasswordCredential(true);
    knownIds([EMAIL]);
    render(wrap(<Login />));
    expect(chipRow()).toBeNull();
    expect(savedPasswordsChip()).toBeNull();
    fireEvent.click(tab('Username'));
    expect(chipRow()).toBeNull();
    fireEvent.click(tab('Email'));
    expect(chipTexts()).toEqual([EMAIL, SIGN_IN_COPY.savedPasswordsChip]);
  });
});

describe('"Saved passwords" chip', () => {
  beforeEach(() => knownIds([PHONE, EMAIL, 'asha']));

  it('is not shown in Safari / Firefox (no PasswordCredential)', () => {
    render(wrap(<Login />));
    expect(chipTexts()).toEqual(['+91 81309 28886']);
    expect(savedPasswordsChip()).toBeNull();
  });

  it('is shown with PasswordCredential, tracked as login.saved_password', () => {
    setPasswordCredential(true);
    render(wrap(<Login />));
    const chip = savedPasswordsChip()!;
    expect(chip.getAttribute('data-track-id')).toBe(UiElement.LOGIN_SAVED_PASSWORD);
    expect(chip.getAttribute('data-track-id')).toBe('login.saved_password');
    expect(chipRow()!.contains(chip)).toBe(true);
  });

  it('a picked email: switches to the Email tab, fills it and signs in with that email and password', async () => {
    setPasswordCredential(true);
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: EMAIL, password: PASSWORD }));
    render(wrap(<Login />));
    await act(async () => fireEvent.click(savedPasswordsChip()!));
    expect(credentialsGet).toHaveBeenCalledWith({ password: true, mediation: 'required' });
    expect(tab('Email').getAttribute('aria-pressed')).toBe('true');
    expect(input('Email').value).toBe(EMAIL);
    expect(auth.loginWithPassword).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPassword).toHaveBeenCalledWith(EMAIL, PASSWORD);
    expect(auth.requestOtp).not.toHaveBeenCalled();
    expect(credentialsStore).not.toHaveBeenCalled(); // saved already
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('a picked username: switches to the Username tab and signs in with the normalised username', async () => {
    setPasswordCredential(true);
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: 'Asha', password: PASSWORD }));
    render(wrap(<Login />));
    await act(async () => fireEvent.click(savedPasswordsChip()!));
    expect(tab('Username').getAttribute('aria-pressed')).toBe('true');
    expect(input('Username').value).toBe('asha');
    expect(auth.loginWithPassword).toHaveBeenCalledWith('asha', PASSWORD);
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('a picked phone number from the Email tab: back to the Phone tab with the number filled', async () => {
    setPasswordCredential(true);
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: '+91 81309 28886', password: PASSWORD }));
    render(wrap(<Login />));
    fireEvent.click(tab('Email'));
    await act(async () => fireEvent.click(savedPasswordsChip()!));
    expect(tab('Phone').getAttribute('aria-pressed')).toBe('true');
    expect(phoneBox().value.replace(/\D/g, '')).toBe('8130928886');
    expect(auth.loginWithPassword).toHaveBeenCalledWith(PHONE, PASSWORD);
  });

  it('nothing picked (null): nothing happens', async () => {
    setPasswordCredential(true);
    render(wrap(<Login />));
    fireEvent.click(tab('Email'));
    await act(async () => fireEvent.click(savedPasswordsChip()!));
    expect(credentialsGet).toHaveBeenCalledTimes(1);
    expect(auth.loginWithPassword).not.toHaveBeenCalled();
    expect(tab('Email').getAttribute('aria-pressed')).toBe('true');
    expect(input('Email').value).toBe('');
    expect(savedPasswordsChip()!.hasAttribute('disabled')).toBe(false);
  });

  it('a wrong saved password shows the error and stays on the first step', async () => {
    setPasswordCredential(true);
    auth.loginWithPassword.mockRejectedValue(
      Object.assign(new Error('Incorrect username or password.'), { name: 'NotAuthorizedException' })
    );
    credentialsGet.mockResolvedValue(new FakePasswordCredential({ id: EMAIL, password: PASSWORD }));
    render(wrap(<Login />));
    await act(async () => fireEvent.click(savedPasswordsChip()!));
    expect(screen.getAllByText('Incorrect username or password.').length).toBeGreaterThan(0);
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(input('Email').value).toBe(EMAIL);
  });
});
