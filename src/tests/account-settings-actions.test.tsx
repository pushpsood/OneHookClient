// @vitest-environment jsdom
/**
 * Account settings actions: each control shows a spinner and is disabled while its request runs (a
 * second click is ignored), shows the new state the moment the request succeeds without waiting for
 * the background refetch, and keeps (rolls back to) the previous state with an error when it fails.
 * Covers Google link/unlink, email, passkeys (list, add, remove, recovery marker), recovery setup,
 * "Start over with new encryption keys" and this browser's history status copy.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ToastProvider } from '../components/common/Toast';
import { IdentityApi } from '../api/identity';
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

const social = vi.hoisted(() => ({ linkGoogleAccount: vi.fn(), linkAppleAccount: vi.fn() }));
vi.mock('../lib/social-link', () => social);

/** The encryption manager every component builds, faked at the class boundary. */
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

const recovery = vi.hoisted(() => ({ setUpRestorePasskey: vi.fn(), readRecoveryChecklist: vi.fn() }));
vi.mock('../lib/account-recovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/account-recovery')>();
  return {
    ...actual,
    // Profile > Passkeys runs the real flow; Account recovery's button is checked against a fake.
    setUpRestorePasskey: (...args: Parameters<typeof actual.setUpRestorePasskey>) =>
      recovery.setUpRestorePasskey.getMockImplementation() ? recovery.setUpRestorePasskey(...args) : actual.setUpRestorePasskey(...args),
    readRecoveryChecklist: recovery.readRecoveryChecklist,
  };
});

import { AccountSettingsCard } from '../components/profile/AccountSettingsCard';
import { AccountRecoveryDialog } from '../components/profile/AccountRecoveryDialog';
import { DeviceManagementCard } from '../components/profile/DeviceManagementCard';
import { PASSKEY_COPY } from '../lib/passkey-management';
import { PASSKEY_ACTION_COPY, PASSKEY_STATUS_COPY, RECOVERY_CHECKLIST_COPY } from '../lib/passkey-status';
import { RECOVERY_COPY } from '../lib/account-recovery';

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

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function wrap(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const auth = {
  getCurrentUser: vi.fn(),
  listPasskeys: vi.fn(),
  registerWebAuthn: vi.fn(),
  registerPasskey: vi.fn(),
  deletePasskey: vi.fn(),
};

const PASSKEY_A = {
  credentialId: 'cred-A',
  friendlyCredentialName: 'iCloud Keychain',
  relyingPartyId: 'onehook.club',
  authenticatorAttachment: 'platform',
  authenticatorTransports: ['internal'],
  createdAt: new Date('2026-03-04T10:00:00Z'),
};
const PASSKEY_B = {
  credentialId: 'cred-B',
  friendlyCredentialName: 'YubiKey',
  relyingPartyId: 'onehook.club',
  authenticatorAttachment: 'cross-platform',
  authenticatorTransports: ['usb'],
  createdAt: new Date('2026-05-06T10:00:00Z'),
};

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1' } as unknown as UserProfile });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.getCurrentUser.mockResolvedValue({ username: 'u1', email: '', sub: 'u1' });
  auth.listPasskeys.mockResolvedValue([]);
  enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: false });
  enc.revokePasskeyRecords.mockResolvedValue(undefined);
  enc.storeKeyInPasskey.mockResolvedValue({ result: 'written', credentialId: null });
  enc.recordPasskeySignInOnly.mockResolvedValue(undefined);
  enc.initialize.mockResolvedValue(undefined);
  enc.holdsHistoryKey.mockResolvedValue(false);
  enc.getDeviceOverview.mockResolvedValue({ devices: [], historyStatus: 'holding', currentDeviceId: 'd1' });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const googleButton = () => screen.getByRole('button', { name: /(Link|Unlink) Google/ });

const appleButton = () => screen.getByRole('button', { name: /(Link|Unlink) Apple/ }) as HTMLButtonElement;

describe('Apple account settings', () => {
  it('preserves the other link, ignores duplicate taps, and reconciles stale link and unlink reads', async () => {
    const user = { userId: 'u1', googleId: 'google' };
    const getUser = vi.spyOn(IdentityApi, 'getUser').mockResolvedValue(user as never);
    const unlink = vi.spyOn(IdentityApi, 'unlinkSocial').mockResolvedValue({} as never);
    render(wrap(<AccountSettingsCard />));
    await screen.findByText('Unlink Google');
    const link = deferred();
    social.linkAppleAccount.mockReturnValueOnce(link.promise);
    fireEvent.click(appleButton());
    fireEvent.click(appleButton());
    expect(social.linkAppleAccount).toHaveBeenCalledTimes(1);
    expect(appleButton().disabled).toBe(true);
    await act(async () => link.resolve());
    await waitFor(() => expect(getUser).toHaveBeenCalledTimes(2));
    expect(appleButton().textContent).toContain('Unlink Apple');
    getUser.mockResolvedValue({ ...user, appleId: 'apple' } as never);
    fireEvent.click(appleButton());
    expect(unlink).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Unlink$/ })));
    expect(unlink).toHaveBeenCalledWith('APPLE');
    expect(appleButton().textContent).toBe('Link Apple');
    expect(googleButton().textContent).toBe('Unlink Google');
  });

  it('quietly recovers from a closed Apple popup and lets the member retry errors', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
    render(wrap(<AccountSettingsCard />));
    social.linkAppleAccount.mockRejectedValueOnce(new Error('Apple sign-in was cancelled.'))
      .mockRejectedValueOnce(new Error('Could not reach Apple sign-in.')).mockResolvedValueOnce(undefined);
    await act(async () => fireEvent.click(appleButton()));
    expect(screen.queryByText('Apple sign-in was cancelled.')).toBeNull();
    await act(async () => fireEvent.click(appleButton()));
    expect(await screen.findByText('Could not reach Apple sign-in.')).toBeTruthy();
    await act(async () => fireEvent.click(appleButton()));
    expect(appleButton().textContent).toBe('Unlink Apple');
  });
});

describe('Google link', () => {
  it('is guarded while in flight, flips to Unlink at once on success, and a stale refetch cannot flip it back', async () => {
    const getUser = vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(getUser).toHaveBeenCalledTimes(1));

    const link = deferred();
    social.linkGoogleAccount.mockReturnValue(link.promise);
    // The refetch after linking first returns a stale read (no googleId) and then never again resolves.
    const staleRead = deferred<unknown>();
    getUser.mockReturnValueOnce(staleRead.promise as never);

    fireEvent.click(googleButton());
    fireEvent.click(googleButton());
    expect(social.linkGoogleAccount).toHaveBeenCalledTimes(1);
    expect((googleButton() as HTMLButtonElement).disabled).toBe(true);
    expect(googleButton().getAttribute('aria-busy')).toBe('true');
    expect(googleButton().querySelector('.animate-spin')).toBeTruthy();

    await act(async () => link.resolve());
    // Linked before the refetch answers.
    expect(googleButton().textContent).toMatch(/Unlink Google/);
    expect((googleButton() as HTMLButtonElement).disabled).toBe(false);

    await act(async () => staleRead.resolve({ userId: 'u1' }));
    expect(googleButton().textContent).toMatch(/Unlink Google/);
  });

  it('picks up the linked email from the background refetch', async () => {
    const getUser = vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(getUser).toHaveBeenCalled());
    social.linkGoogleAccount.mockResolvedValue(undefined);
    getUser.mockResolvedValue({ userId: 'u1', googleId: 'g-1', googleEmail: 'asha@gmail.com' } as never);

    await act(async () => fireEvent.click(googleButton()));
    await waitFor(() => expect(googleButton().textContent).toContain('asha@gmail.com'));
  });

  it('stays Link Google and shows the error when linking fails', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
    render(wrap(<AccountSettingsCard />));
    social.linkGoogleAccount.mockRejectedValue(new Error('Google sign-in was cancelled.'));

    await act(async () => fireEvent.click(googleButton()));
    expect(googleButton().textContent).toMatch(/^Link Google/);
    expect(await screen.findByText('Google sign-in was cancelled.')).toBeTruthy();
    expect((googleButton() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Google unlink', () => {
  const linkedUser = { userId: 'u1', googleId: 'g-1', googleEmail: 'asha@gmail.com' };

  it('rolls back to linked with an error when the unlink fails', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue(linkedUser as never);
    const unlink = deferred<unknown>();
    const unlinkSpy = vi.spyOn(IdentityApi, 'unlinkSocial').mockReturnValue(unlink.promise as never);
    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(googleButton().textContent).toMatch(/Unlink Google/));

    fireEvent.click(googleButton());
    const confirm = screen.getByRole('button', { name: /^Unlink$/ });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(unlinkSpy).toHaveBeenCalledTimes(1);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(confirm.querySelector('.animate-spin')).toBeTruthy();

    await act(async () => unlink.reject(new Error('Add another sign-in method first.')));
    expect(await screen.findByText('Add another sign-in method first.')).toBeTruthy();
    expect(googleButton().textContent).toMatch(/Unlink Google \(asha@gmail.com\)/);
  });

  it('shows Link Google at once on success, before the refetch returns', async () => {
    const getUser = vi.spyOn(IdentityApi, 'getUser').mockResolvedValue(linkedUser as never);
    vi.spyOn(IdentityApi, 'unlinkSocial').mockResolvedValue({} as never);
    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(googleButton().textContent).toMatch(/Unlink Google/));
    // The refetch still says linked (a stale read); it must not undo the unlink.
    getUser.mockResolvedValue(linkedUser as never);

    fireEvent.click(googleButton());
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Unlink$/ })));
    expect(googleButton().textContent).toMatch(/^Link Google/);
    await waitFor(() => expect(getUser).toHaveBeenCalledTimes(2));
    expect(googleButton().textContent).toMatch(/^Link Google/);
  });
});

describe('email link', () => {
  it('guards the verify button and shows the email as soon as it is linked', async () => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockResolvedValue({} as never);
    const verify = deferred<unknown>();
    const linkSpy = vi.spyOn(IdentityApi, 'linkEmail').mockReturnValue(verify.promise as never);
    render(wrap(<AccountSettingsCard />));

    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'asha@onehook.club' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add' })));
    fireEvent.change(screen.getByPlaceholderText('000000'), { target: { value: '123456' } });
    const verifyButton = screen.getByRole('button', { name: 'Verify' });
    fireEvent.click(verifyButton);
    fireEvent.click(verifyButton);
    expect(linkSpy).toHaveBeenCalledTimes(1);
    expect((verifyButton as HTMLButtonElement).disabled).toBe(true);

    await act(async () => verify.resolve({}));
    expect(screen.getByText(/asha@onehook.club/)).toBeTruthy();
  });
});

describe('email change', () => {
  it('lets a member with an email change it, and says the new one replaces the current one', async () => {
    const getUser = vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1', email: 'old@onehook.club' } as never);
    vi.spyOn(IdentityApi, 'requestEmailOtp').mockResolvedValue({} as never);
    const linkSpy = vi.spyOn(IdentityApi, 'linkEmail').mockImplementation(async () => {
      // The server now reports the new email.
      getUser.mockResolvedValue({ userId: 'u1', email: 'new@onehook.club' } as never);
      return {} as never;
    });
    render(wrap(<AccountSettingsCard />));

    expect((await screen.findAllByText(/old@onehook.club/)).length).toBeGreaterThan(0);
    expect(screen.queryByPlaceholderText('you@example.com')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));

    expect(screen.getByTestId('email-change-note').textContent).toMatch(/replaces old@onehook.club/);
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'new@onehook.club' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add' })));
    fireEvent.change(screen.getByPlaceholderText('000000'), { target: { value: '123456' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Verify' })));

    expect(linkSpy).toHaveBeenCalledWith('new@onehook.club', '123456');
    expect(screen.getAllByText(/new@onehook.club/).length).toBeGreaterThan(0);
    // The verified line shows the new email; the toast says it replaced the old one.
    await waitFor(() => {
      const verified = screen.getByText(/✓ Verified/).parentElement?.textContent ?? '';
      expect(verified).toContain('new@onehook.club');
      expect(verified).not.toContain('old@onehook.club');
    });
    expect(screen.getByText(/new@onehook.club replaces old@onehook.club/)).toBeTruthy();
    expect(screen.queryByTestId('email-change-note')).toBeNull();
  });
});

describe('passkeys', () => {
  beforeEach(() => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
  });

  it('lists name, kind and date, and whether each passkey restores messages', async () => {
    auth.listPasskeys.mockResolvedValue([PASSKEY_A, PASSKEY_B]);
    // The record's wrapId is base64url; Cognito's spelling must still match.
    enc.passkeyRecords.mockResolvedValue({
      activeEpoch: 2,
      records: [{ epoch: 2, method: 'PASSKEY_BLOB', wrapId: 'cred-A' }, { epoch: 2, method: 'PASSKEY_SIGNIN_ONLY', wrapId: 'cred-B' }],
      holdsActiveKey: true,
    });
    render(wrap(<AccountSettingsCard />));

    const list = await screen.findByRole('list', { name: 'Your passkeys' });
    await waitFor(() => expect(within(list).getAllByTestId('passkey-status')).toHaveLength(2));
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('iCloud Keychain');
    expect(items[0].textContent).toContain('Built into a device');
    expect(items[0].textContent).toMatch(/Added .*2026/);
    expect(items[0].textContent).toContain(PASSKEY_STATUS_COPY.restores);
    expect(items[1].textContent).toContain('YubiKey');
    expect(items[1].textContent).toContain(PASSKEY_STATUS_COPY['signs-in-only']);
    expect(items[1].textContent).toContain(PASSKEY_ACTION_COPY.saveRestoring);
  });

  it('offers Fix only for a passkey this browser knows; otherwise says where to open OneHook', async () => {
    localStorage.setItem('onehook.knownPasskeys.u1', JSON.stringify(['cred-A']));
    auth.listPasskeys.mockResolvedValue([PASSKEY_A, PASSKEY_B]);
    enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: true });
    render(wrap(<AccountSettingsCard />));
    const fix = await screen.findByRole('button', { name: 'Fix iCloud Keychain' });
    expect(screen.queryByRole('button', { name: 'Fix YubiKey' })).toBeNull();
    expect(screen.getByText(PASSKEY_ACTION_COPY.notHere)).toBeTruthy();

    enc.storeKeyInPasskey.mockResolvedValue({ result: 'written', credentialId: 'cred-A' });
    await act(async () => fireEvent.click(fix));
    expect(enc.storeKeyInPasskey).toHaveBeenCalledWith('cred-A');
    expect(await screen.findByText(PASSKEY_COPY.fixed)).toBeTruthy();
    localStorage.removeItem('onehook.knownPasskeys.u1');
  });

  it('adds a passkey once per click burst, shows it at once; without activation one inline tap stores the key', async () => {
    auth.listPasskeys.mockResolvedValueOnce([PASSKEY_A]);
    enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: true });
    render(wrap(<AccountSettingsCard />));
    await screen.findByText('iCloud Keychain');

    const register = deferred<{ credentialId: string; largeBlobSupported: boolean }>();
    auth.registerPasskey.mockReturnValue(register.promise);
    auth.listPasskeys.mockResolvedValue([PASSKEY_A]);
    enc.storeKeyInPasskey.mockResolvedValue({ result: 'written', credentialId: 'cred-C' });

    const add = screen.getByRole('button', { name: /Add a passkey/ });
    fireEvent.click(add);
    fireEvent.click(add);
    await waitFor(() => expect(auth.registerPasskey).toHaveBeenCalledTimes(1));
    expect((screen.getByRole('button', { name: /Adding passkey/ }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => register.resolve({ credentialId: 'cred-C', largeBlobSupported: true }));
    const list = screen.getByRole('list', { name: 'Your passkeys' });
    expect(list.textContent).toContain(PASSKEY_COPY.newPasskey);
    // jsdom has no navigator.userActivation: the reason and one button, inline (no dialog).
    expect((await screen.findByTestId('passkey-store-message')).textContent).toBe(RECOVERY_COPY.secondPrompt);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(enc.storeKeyInPasskey).not.toHaveBeenCalled();
    const save = screen.getByRole('button', { name: RECOVERY_COPY.saveButton });
    expect(save.getAttribute('data-track-id')).toBe('settings.passkey_add');
    expect(save.getAttribute('data-track-value')).toBe('store_key');
    await act(async () => fireEvent.click(save));
    expect(enc.storeKeyInPasskey).toHaveBeenCalledWith('cred-C');
    expect(await screen.findByText(PASSKEY_COPY.addedWithRecovery)).toBeTruthy();
    expect(screen.queryByTestId('passkey-store-step')).toBeNull();
  });

  describe('with the tap’s activation still there (Chrome)', () => {
    let activation: { isActive: boolean };
    beforeEach(() => {
      activation = { isActive: true };
      Object.defineProperty(navigator, 'userActivation', { configurable: true, get: () => activation });
    });
    afterEach(() => {
      delete (navigator as { userActivation?: unknown }).userActivation;
    });

    it('stores the key right after the passkey is created, the reason inline while the prompt is up', async () => {
      auth.listPasskeys.mockResolvedValue([PASSKEY_A]);
      enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: true });
      render(wrap(<AccountSettingsCard />));
      await screen.findByText('iCloud Keychain');
      auth.registerPasskey.mockResolvedValue({ credentialId: 'cred-C', largeBlobSupported: true });
      const write = deferred<{ result: 'written'; credentialId: string }>();
      enc.storeKeyInPasskey.mockReturnValue(write.promise);

      await act(async () => fireEvent.click(screen.getByRole('button', { name: /Add a passkey/ })));
      await waitFor(() => expect(enc.storeKeyInPasskey).toHaveBeenCalledWith('cred-C'));
      expect(screen.getByTestId('passkey-store-message').textContent).toBe(RECOVERY_COPY.saving);
      expect(screen.queryByRole('button', { name: RECOVERY_COPY.saveButton })).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();

      await act(async () => write.resolve({ result: 'written', credentialId: 'cred-C' }));
      expect(await screen.findByText(PASSKEY_COPY.addedWithRecovery)).toBeTruthy();
      expect(screen.queryByTestId('passkey-store-step')).toBeNull();
    });

    it('a refused immediate attempt (NotAllowedError) offers the inline save button once; "Not now" leaves it not stored', async () => {
      auth.listPasskeys.mockResolvedValue([PASSKEY_A]);
      enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: true });
      render(wrap(<AccountSettingsCard />));
      await screen.findByText('iCloud Keychain');
      auth.registerPasskey.mockResolvedValue({ credentialId: 'cred-C', largeBlobSupported: true });
      // writePasskey maps NotAllowedError to "cancelled".
      enc.storeKeyInPasskey.mockResolvedValue({ result: 'cancelled', credentialId: null });

      await act(async () => fireEvent.click(screen.getByRole('button', { name: /Add a passkey/ })));
      expect(await screen.findByRole('button', { name: RECOVERY_COPY.saveButton })).toBeTruthy();
      expect(enc.storeKeyInPasskey).toHaveBeenCalledTimes(1);

      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Not now' })));
      expect(await screen.findByText(RECOVERY_COPY.notStored)).toBeTruthy();
      expect(enc.storeKeyInPasskey).toHaveBeenCalledTimes(1);
    });
  });

  it('on a refused duplicate, says the device already has a passkey and uses it', async () => {
    auth.listPasskeys.mockResolvedValue([PASSKEY_A]);
    enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: true });
    render(wrap(<AccountSettingsCard />));
    await screen.findByText('iCloud Keychain');
    auth.registerPasskey.mockRejectedValue(Object.assign(new Error('raw'), { name: 'PasskeyAlreadyExists' }));
    enc.storeKeyInPasskey.mockResolvedValue({ result: 'written', credentialId: 'cred-A' });

    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Add a passkey/ })));
    expect((await screen.findByTestId('passkey-store-message')).textContent).toMatch(/already has a passkey for this account, so we’ll use it/);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: RECOVERY_COPY.saveButton })));
    expect(enc.storeKeyInPasskey).toHaveBeenCalledWith(['cred-A']);
    expect(screen.queryByText(PASSKEY_COPY.newPasskey)).toBeNull();
  });

  it('removes a restoring passkey after a warning, then deletes its records', async () => {
    auth.listPasskeys.mockResolvedValue([PASSKEY_A, PASSKEY_B]);
    enc.passkeyRecords.mockResolvedValue({ activeEpoch: 2, records: [{ epoch: 2, method: 'PASSKEY_BLOB', wrapId: 'cred-A' }], holdsActiveKey: true });
    render(wrap(<AccountSettingsCard />));
    await screen.findByText(PASSKEY_STATUS_COPY.restores);

    const remove = deferred();
    auth.deletePasskey.mockReturnValue(remove.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Remove iCloud Keychain' }));
    expect(screen.getByText(/This passkey restores your messages\. Removing it/)).toBeTruthy();
    expect(screen.getByText(/It is the only one/)).toBeTruthy();

    // Later reads no longer include it.
    auth.listPasskeys.mockResolvedValue([PASSKEY_B]);
    enc.passkeyRecords.mockResolvedValue({ activeEpoch: 2, records: [], holdsActiveKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' }));
    const rowButton = screen.getByRole('button', { name: 'Remove iCloud Keychain' }) as HTMLButtonElement;
    expect(rowButton.disabled).toBe(true);
    expect(rowButton.textContent).toContain('Removing');
    fireEvent.click(rowButton);
    expect(auth.deletePasskey).toHaveBeenCalledTimes(1);
    expect(auth.deletePasskey).toHaveBeenCalledWith('cred-A');

    await act(async () => remove.resolve());
    expect(screen.queryByText('iCloud Keychain')).toBeNull();
    expect(enc.revokePasskeyRecords).toHaveBeenCalledWith('cred-A');
    expect(await screen.findByText(PASSKEY_COPY.removed)).toBeTruthy();
  });

  it('keeps the passkey and shows the error when removal fails', async () => {
    auth.listPasskeys.mockResolvedValue([PASSKEY_B]);
    render(wrap(<AccountSettingsCard />));
    await screen.findByText('YubiKey');
    auth.deletePasskey.mockRejectedValue(new Error('Network request failed'));

    fireEvent.click(screen.getByRole('button', { name: 'Remove YubiKey' }));
    expect(screen.queryByText(/turns that recovery off/)).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove passkey' })));
    expect(await screen.findByText('Network request failed')).toBeTruthy();
    expect(screen.getByText('YubiKey')).toBeTruthy();
    expect(enc.revokePasskeyRecords).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Remove YubiKey' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Start over with new encryption keys', () => {
  beforeEach(() => {
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
  });

  const openDialog = () => {
    fireEvent.click(screen.getByRole('button', { name: /^Start over$/ }));
    return screen.getByRole('dialog', { name: /Start over with new encryption keys/ });
  };

  it('explains the loss, needs the typed phrase, and runs the reset once', async () => {
    render(wrap(<AccountSettingsCard />));
    const dialog = openDialog();
    expect(dialog.textContent).toMatch(/earlier messages can no longer be restored, on this browser or any other device/i);

    const confirm = within(dialog).getByRole('button', { name: 'Start over' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'start over' } });
    expect(confirm.disabled).toBe(false);

    const reset = deferred<boolean>();
    enc.resetHistoryKey.mockReturnValue(reset.promise);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(enc.resetHistoryKey).toHaveBeenCalledTimes(1);
    expect(confirm.disabled).toBe(true);
    expect(confirm.querySelector('.animate-spin')).toBeTruthy();

    await act(async () => reset.resolve(true));
    expect(within(dialog).getByRole('status').textContent).toMatch(/started over/i);
  });

  it('says another device changed the keys when the reset loses the race', async () => {
    enc.resetHistoryKey.mockResolvedValue(false);
    render(wrap(<AccountSettingsCard />));
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'START OVER' } });
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Start over' })));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/Another of your devices changed your encryption keys/);
  });
});

describe('recovery checklist', () => {
  const open = { passkeyDone: false, onlySignInPasskeys: false, finished: false, passkeyAction: 'create' as const };

  it('starts one setup per click burst and shows Recovery finished as soon as it succeeds', async () => {
    const setup = deferred<{ kind: 'protected' }>();
    recovery.setUpRestorePasskey.mockImplementation(() => setup.promise);
    const onChecklistChange = vi.fn();
    render(wrap(<AccountRecoveryDialog userId="u1" open checklist={open} onClose={() => {}} onChecklistChange={onChecklistChange} />));

    expect(screen.getByTestId('recovery-status').textContent).toContain(RECOVERY_CHECKLIST_COPY.notFinished);
    expect(screen.getByTestId('checkpoint-icloud').textContent).toContain(RECOVERY_CHECKLIST_COPY.icloudInfo);
    const button = screen.getByRole('button', { name: RECOVERY_CHECKLIST_COPY.passkeyMissing }) as HTMLButtonElement;
    fireEvent.click(button);
    fireEvent.click(button);
    expect(recovery.setUpRestorePasskey).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.querySelector('.animate-spin')).toBeTruthy();

    await act(async () => setup.resolve({ kind: 'protected' }));
    expect(onChecklistChange).toHaveBeenCalledWith(expect.objectContaining({ finished: true }));
    recovery.setUpRestorePasskey.mockReset();
  });

  it('says a sign-in-only passkey can’t restore and keeps the checkpoint open', () => {
    render(
      wrap(
        <AccountRecoveryDialog
          userId="u1"
          open
          checklist={{ ...open, onlySignInPasskeys: true }}
          onClose={() => {}}
          onChecklistChange={() => {}}
        />
      )
    );
    expect(screen.getByText(RECOVERY_CHECKLIST_COPY.onlySignIn)).toBeTruthy();
    expect(screen.getByTestId('recovery-status').textContent).toContain(RECOVERY_CHECKLIST_COPY.notFinished);
  });
});

describe('this browser’s history status', () => {
  it('explains a browser that can read new messages only, and offers restore or start over', async () => {
    enc.getDeviceOverview.mockResolvedValue({ devices: [], historyStatus: 'not-yet', currentDeviceId: 'd1' });
    render(wrap(<DeviceManagementCard />));

    await waitFor(() => expect(screen.getByTestId('history-status-title').textContent).toBe('This browser can read new messages only, for now'));
    expect(screen.getByText(/locked with a key it doesn’t have yet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Restore earlier messages/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Start over$/ }));
    expect(screen.getByRole('dialog', { name: /Start over with new encryption keys/ })).toBeTruthy();
  });

  it('says nothing about the status until the registry answers, then shows it with its actions', async () => {
    // Slow on purpose: CI once found the "new messages only" title before the restore button existed.
    enc.getDeviceOverview.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ devices: [], historyStatus: 'not-yet', currentDeviceId: 'd1' }), 50))
    );
    render(wrap(<DeviceManagementCard />));
    expect(screen.getByTestId('history-status-title').textContent).toBe('Checking this browser…');
    expect(screen.queryByRole('button', { name: /Restore earlier messages/ })).toBeNull();

    await waitFor(() =>
      expect(screen.getByTestId('history-status-title').textContent).toBe('This browser can read new messages only, for now')
    );
    expect(screen.getByRole('button', { name: /Restore earlier messages/ })).toBeTruthy();
  });

  it('offers neither restore nor start over once this browser holds the key', async () => {
    render(wrap(<DeviceManagementCard />));
    await waitFor(() => expect(screen.getByTestId('history-status-title').textContent).toBe('This browser can read all your messages'));
    expect(screen.queryByRole('button', { name: /Restore earlier messages/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Start over$/ })).toBeNull();
  });
});
