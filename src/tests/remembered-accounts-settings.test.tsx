// @vitest-environment jsdom
/**
 * Account settings keep this browser's remembered account (lib/remembered-accounts.ts) right: adding
 * or removing a passkey updates `hasPasskey` (and learns the user handle when missing), and deleting
 * the account forgets it so the sign-in screen no longer offers "Continue as".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ToastProvider } from '../components/common/Toast';
import { IdentityApi } from '../api/identity';
import { ProfileApi } from '../api/profile';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';

vi.mock('../lib/passkey-blob', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/passkey-blob')>()),
  canCreatePasskeyHere: async () => true,
}));

vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: () => false,
}));
vi.mock('../lib/social-link', () => ({ linkGoogleAccount: vi.fn() }));

const enc = vi.hoisted(() => ({
  initialize: vi.fn(),
  passkeyRecords: vi.fn(),
  revokePasskeyRecords: vi.fn(),
  storeKeyInPasskey: vi.fn(),
  recordPasskeySignInOnly: vi.fn(),
  resetHistoryKey: vi.fn(),
  getDeviceOverview: vi.fn(),
  holdsHistoryKey: vi.fn(),
}));
vi.mock('../lib/chat-encryption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-encryption')>();
  class FakeManager {
    initialize = enc.initialize;
    passkeyRecords = enc.passkeyRecords;
    revokePasskeyRecords = enc.revokePasskeyRecords;
    storeKeyInPasskey = enc.storeKeyInPasskey;
    recordPasskeySignInOnly = enc.recordPasskeySignInOnly;
    resetHistoryKey = enc.resetHistoryKey;
    getDeviceOverview = enc.getDeviceOverview;
    holdsHistoryKey = enc.holdsHistoryKey;
  }
  return { ...actual, ChatEncryptionManager: FakeManager };
});

import { PasskeysSection } from '../components/profile/PasskeysSection';
import { AccountSettingsCard } from '../components/profile/AccountSettingsCard';
import { loadRememberedAccounts, recordSignIn } from '../lib/remembered-accounts';

beforeAll(() => {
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
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  }
});

const auth = {
  getCurrentUser: vi.fn(),
  listPasskeys: vi.fn(),
  registerWebAuthn: vi.fn(),
  registerPasskey: vi.fn(),
  deletePasskey: vi.fn(),
  getPasskeyUserHandle: vi.fn(),
  logout: vi.fn(),
};
const PASSKEY_A = { credentialId: 'cred-A', friendlyCredentialName: 'iCloud Keychain', createdAt: new Date('2026-03-04T10:00:00Z') };

const wrap = (node: ReactNode) => <ToastProvider>{node}</ToastProvider>;
const entry = () => loadRememberedAccounts().find((a) => a.sub === 'u1');

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1', name: 'Asha' } as unknown as UserProfile });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
  auth.getCurrentUser.mockResolvedValue({ username: 'u1', email: '', sub: 'u1' });
  auth.listPasskeys.mockResolvedValue([]);
  auth.getPasskeyUserHandle.mockResolvedValue({ userHandle: 'aGFuZGxl', userName: 'u1' });
  enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: false });
  enc.revokePasskeyRecords.mockResolvedValue(undefined);
  enc.storeKeyInPasskey.mockResolvedValue({ result: 'written', credentialId: null });
  enc.recordPasskeySignInOnly.mockResolvedValue(undefined);
  enc.initialize.mockResolvedValue(undefined);
  enc.holdsHistoryKey.mockResolvedValue(false);
  enc.getDeviceOverview.mockResolvedValue({ devices: [], historyStatus: 'holding', currentDeviceId: 'd1' });
  recordSignIn({ username: 'user-u1', sub: 'u1', displayName: 'Asha', hasPasskey: false, passkeyUserHandle: null }, 1_000);
  recordSignIn({ username: 'user-other', sub: 'other', displayName: 'Other', hasPasskey: true }, 500);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Passkeys section keeps the remembered account in step', () => {
  it('adding a passkey sets hasPasskey and learns the user handle; removing the last one clears it', async () => {
    render(wrap(<PasskeysSection userId="u1" />));
    await screen.findByText(/No passkeys on your account yet/);
    expect(entry()?.hasPasskey).toBe(false);

    auth.registerPasskey.mockResolvedValue({ credentialId: 'cred-A', largeBlobSupported: true });
    auth.listPasskeys.mockResolvedValue([PASSKEY_A]);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Add a passkey/ })));
    await waitFor(() => expect(entry()).toMatchObject({ hasPasskey: true, passkeyUserHandle: 'aGFuZGxl' }));
    await screen.findByText('iCloud Keychain');
    // The list order (most recently used first) is not changed by a settings update.
    expect(loadRememberedAccounts().map((a) => a.sub)).toEqual(['u1', 'other']);

    auth.deletePasskey.mockResolvedValue(undefined);
    auth.listPasskeys.mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove iCloud Keychain' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' })));
    await waitFor(() => expect(entry()?.hasPasskey).toBe(false));
    // The other remembered account is untouched.
    expect(loadRememberedAccounts().find((a) => a.sub === 'other')?.hasPasskey).toBe(true);
  });

  it('a failed list load leaves the remembered entry as it was', async () => {
    recordSignIn({ username: 'user-u1', sub: 'u1', hasPasskey: true }, 2_000);
    auth.listPasskeys.mockRejectedValue(new Error('offline'));
    render(wrap(<PasskeysSection userId="u1" />));
    await screen.findByText('Could not load your passkeys.');
    expect(entry()?.hasPasskey).toBe(true);
  });
});

describe('deleting the account', () => {
  it('forgets it on this browser and keeps the other remembered accounts', async () => {
    vi.spyOn(ProfileApi, 'delete').mockResolvedValue(undefined as never);
    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: /Delete Profile/ }));
    fireEvent.change(screen.getByPlaceholderText('DELETE'), { target: { value: 'DELETE' } });
    // The component signs out 2 s later; keep that timer from firing after the test.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Delete/ })));
    expect(ProfileApi.delete).toHaveBeenCalledWith('u1');
    expect(entry()).toBeUndefined();
    expect(loadRememberedAccounts().map((a) => a.sub)).toEqual(['other']);
    vi.clearAllTimers();
  });
});
