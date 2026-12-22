// @vitest-environment jsdom
/**
 * Passkeys carry a name the member recognises (lib/passkey-user-details.ts): the creation request's
 * user name / display name become "username · masked phone", existing passkeys are renamed through
 * the WebAuthn Signal API after sign-in, and deleting the account tells the password manager to drop
 * the account's passkeys and forgets its saved identifiers.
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

// jsdom serves the page from localhost; treat it as onehook.club unless a test passes 'localhost'.
vi.mock('../lib/passkey-blob', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/passkey-blob')>()),
  canCreatePasskeyHere: async () => true,
}));

vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: (hostname?: string) => hostname === 'localhost',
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

import { AccountSettingsCard } from '../components/profile/AccountSettingsCard';
import {
  passkeyLabel,
  passkeyLabelForAccount,
  signalAccountPasskeysRemoved,
  signalPasskeyUserDetails,
  withPasskeyUserLabel,
} from '../lib/passkey-user-details';
import { rememberSignedInAccount, type RememberAuth } from '../lib/remember-signed-in-account';
import { loadRememberedAccounts, recordSignIn } from '../lib/remembered-accounts';
import { forgetSavedIdentifier, noteSavedIdentifier, savedIdentifiers } from '../lib/saved-password';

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

const MASKED = '+91 ••••• •8886';
const HEX_USERNAME = 'a'.repeat(64);

/** Stubs the global PublicKeyCredential with the given Signal API methods. */
function stubSignalApi(methods: Record<string, unknown>) {
  vi.stubGlobal('PublicKeyCredential', Object.assign(function PublicKeyCredential() {}, methods));
}

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('passkeyLabel', () => {
  it('joins username and masked phone with " · "', () => {
    expect(passkeyLabel({ username: 'jamir', maskedPhone: MASKED })).toBe(`jamir · ${MASKED}`);
  });

  it('uses either part alone when the other is missing, and null when both are', () => {
    expect(passkeyLabel({ username: 'jamir', maskedPhone: null })).toBe('jamir');
    expect(passkeyLabel({ username: '  ', maskedPhone: MASKED })).toBe(MASKED);
    expect(passkeyLabel({ username: null, maskedPhone: undefined })).toBeNull();
    expect(passkeyLabel({})).toBeNull();
  });

  it('builds the signed-in account label from preferred_username and the masked phone', () => {
    const account = { username: HEX_USERNAME, sub: 's1', name: 'Jamir K', phoneNumber: '+919876548886' };
    expect(passkeyLabelForAccount({ ...account, preferredUsername: 'jamir' })).toBe(`jamir · ${MASKED}`);
    expect(passkeyLabelForAccount({ ...account, preferredUsername: null })).toBe(MASKED);
    expect(passkeyLabelForAccount({ ...account, phoneNumber: null, preferredUsername: 'jamir' })).toBe('jamir');
    // Neither: Cognito's values are kept (the display `name` is not used for the label).
    expect(passkeyLabelForAccount({ ...account, phoneNumber: null })).toBeNull();
    expect(passkeyLabelForAccount(null)).toBeNull();
  });
});

describe('withPasskeyUserLabel', () => {
  const userId = new Uint8Array([1, 2, 3, 250]).buffer;
  const request = (): CredentialCreationOptions => ({
    publicKey: {
      challenge: new Uint8Array([9, 9]).buffer,
      rp: { id: 'onehook.club', name: 'OneHook' },
      user: { id: userId, name: HEX_USERNAME, displayName: HEX_USERNAME },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: 60000,
    },
  });

  it('replaces user.name and user.displayName, keeps user.id and every other field', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'new-cred' });
    const credentials = { create, get: vi.fn() } as unknown as CredentialsContainer;
    const onUserHandle = vi.fn();
    const original = request();

    const result = await withPasskeyUserLabel(
      'jamir · ' + MASKED,
      () => credentials.create(original),
      { credentials, onUserHandle }
    );

    expect(result).toEqual({ id: 'new-cred' });
    const sent = create.mock.calls[0][0] as CredentialCreationOptions;
    expect(sent.publicKey?.user).toEqual({ id: userId, name: `jamir · ${MASKED}`, displayName: `jamir · ${MASKED}` });
    expect(sent.publicKey?.user.id).toBe(userId);
    const { user: _sentUser, ...sentRest } = sent.publicKey!;
    const { user: _origUser, ...origRest } = original.publicKey!;
    expect(sentRest).toEqual(origRest);
    // The caller's options object is not mutated.
    expect(original.publicKey?.user.name).toBe(HEX_USERNAME);
    expect(onUserHandle).toHaveBeenCalledWith('AQID-g');
    // Restored afterwards.
    expect(credentials.create).toBe(create);
  });

  it('restores create after a failure', async () => {
    const create = vi.fn().mockRejectedValue(new DOMException('cancelled', 'NotAllowedError'));
    const credentials = { create } as unknown as CredentialsContainer;
    await expect(
      withPasskeyUserLabel('jamir', () => credentials.create(request()), { credentials })
    ).rejects.toThrow('cancelled');
    expect(credentials.create).toBe(create);
  });

  it('deletes its own-property override when create came from the prototype', async () => {
    const create = vi.fn().mockResolvedValue(null);
    const proto = { create };
    const credentials = Object.create(proto) as CredentialsContainer;
    await withPasskeyUserLabel('jamir', () => credentials.create(request()), { credentials });
    expect(Object.prototype.hasOwnProperty.call(credentials, 'create')).toBe(false);
    expect(credentials.create).toBe(create);
    expect((create.mock.calls[0][0] as CredentialCreationOptions).publicKey?.user.name).toBe('jamir');

    await expect(
      withPasskeyUserLabel('jamir', () => Promise.reject(new Error('boom')), { credentials })
    ).rejects.toThrow('boom');
    expect(Object.prototype.hasOwnProperty.call(credentials, 'create')).toBe(false);
  });

  it('leaves Cognito’s values when there is no label', async () => {
    const create = vi.fn().mockResolvedValue(null);
    const credentials = { create } as unknown as CredentialsContainer;
    await withPasskeyUserLabel(null, () => credentials.create(request()), { credentials });
    expect((create.mock.calls[0][0] as CredentialCreationOptions).publicKey?.user.name).toBe(HEX_USERNAME);
  });
});

describe('Signal API calls', () => {
  it('signalPasskeyUserDetails passes rpId, the base64url user handle and the label', async () => {
    const signalCurrentUserDetails = vi.fn().mockResolvedValue(undefined);
    await signalPasskeyUserDetails('aGFu+/==', 'jamir', { api: { signalCurrentUserDetails }, hostname: 'onehook.club' });
    expect(signalCurrentUserDetails).toHaveBeenCalledWith({
      rpId: 'onehook.club',
      userId: 'aGFu-_',
      name: 'jamir',
      displayName: 'jamir',
    });
  });

  it('does nothing on localhost, without the method, a handle or a label; never rejects', async () => {
    const signalCurrentUserDetails = vi.fn().mockRejectedValue(new TypeError('bad'));
    await signalPasskeyUserDetails('aGFu', 'jamir', { api: { signalCurrentUserDetails }, hostname: 'localhost' });
    await signalPasskeyUserDetails(null, 'jamir', { api: { signalCurrentUserDetails }, hostname: 'onehook.club' });
    await signalPasskeyUserDetails('aGFu', null, { api: { signalCurrentUserDetails }, hostname: 'onehook.club' });
    expect(signalCurrentUserDetails).not.toHaveBeenCalled();
    await expect(signalPasskeyUserDetails('aGFu', 'jamir', { api: {}, hostname: 'onehook.club' })).resolves.toBeUndefined();
    await expect(
      signalPasskeyUserDetails('aGFu', 'jamir', { api: { signalCurrentUserDetails }, hostname: 'onehook.club' })
    ).resolves.toBeUndefined();
    const throwing = vi.fn(() => {
      throw new Error('sync');
    });
    await expect(
      signalAccountPasskeysRemoved('aGFu', { api: { signalAllAcceptedCredentials: throwing }, hostname: 'onehook.club' })
    ).resolves.toBeUndefined();
  });
});

describe('after sign-in', () => {
  // The signal is fire-and-forget. Keep a real Identity GET and its backoff out of the next test.
  const lookup = async () => ({ username: 'jamir', phoneNumber: '+919876548886' });
  const fakeAuth = (overrides: Partial<RememberAuth> = {}): RememberAuth => ({
    getSignedInAccount: vi.fn().mockResolvedValue({
      username: HEX_USERNAME,
      sub: 's1',
      name: 'Jamir K',
      phoneNumber: '+919876548886',
      preferredUsername: 'jamir',
    }),
    listPasskeys: vi.fn().mockResolvedValue([{}]),
    getPasskeyUserHandle: vi.fn().mockResolvedValue({ userHandle: 'aGFuZGxl', userName: HEX_USERNAME }),
    ...overrides,
  });

  it('renames the account’s passkeys with signalCurrentUserDetails when the browser has it', async () => {
    const signalCurrentUserDetails = vi.fn().mockResolvedValue(undefined);
    stubSignalApi({ signalCurrentUserDetails });
    await rememberSignedInAccount(fakeAuth(), 1_000, lookup);
    await waitFor(() =>
      expect(signalCurrentUserDetails).toHaveBeenCalledWith({
        rpId: 'onehook.club',
        userId: 'aGFuZGxl',
        name: `jamir · ${MASKED}`,
        displayName: `jamir · ${MASKED}`,
      })
    );
  });

  it('uses the remembered user handle without asking Cognito again', async () => {
    recordSignIn({ username: HEX_USERNAME, sub: 's1', passkeyUserHandle: 'cmVtZW1iZXJlZA' }, 500);
    const signalCurrentUserDetails = vi.fn().mockResolvedValue(undefined);
    stubSignalApi({ signalCurrentUserDetails });
    const auth = fakeAuth();
    await rememberSignedInAccount(auth, 1_000, lookup);
    expect(auth.getPasskeyUserHandle).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(signalCurrentUserDetails).toHaveBeenCalledWith(expect.objectContaining({ userId: 'cmVtZW1iZXJlZA' }))
    );
  });

  it('is skipped when the browser has no signalCurrentUserDetails, and sign-in is still remembered', async () => {
    const signalAllAcceptedCredentials = vi.fn();
    stubSignalApi({ signalAllAcceptedCredentials });
    const entry = await rememberSignedInAccount(fakeAuth(), 1_000, lookup);
    expect(entry?.sub).toBe('s1');
    expect(signalAllAcceptedCredentials).not.toHaveBeenCalled();
  });

  it('a failing signal does not fail sign-in', async () => {
    stubSignalApi({ signalCurrentUserDetails: vi.fn().mockRejectedValue(new Error('provider error')) });
    await expect(rememberSignedInAccount(fakeAuth(), 1_000, lookup)).resolves.toMatchObject({ sub: 's1' });
  });
});

describe('forgetSavedIdentifier', () => {
  it('drops one identifier, matched loosely, and keeps the rest', () => {
    noteSavedIdentifier('+91 98765 48886');
    noteSavedIdentifier('Asha@Example.com');
    noteSavedIdentifier('other');
    forgetSavedIdentifier('+919876548886');
    forgetSavedIdentifier('asha@example.com');
    forgetSavedIdentifier('');
    expect(savedIdentifiers()).toEqual(['other']);
  });
});

describe('deleting the account', () => {
  const auth = {
    getCurrentUser: vi.fn(),
    listPasskeys: vi.fn(),
    registerWebAuthn: vi.fn(),
    registerPasskey: vi.fn(),
    deletePasskey: vi.fn(),
    getPasskeyUserHandle: vi.fn(),
    logout: vi.fn(),
  };
  const wrap = (node: ReactNode) => <ToastProvider>{node}</ToastProvider>;

  beforeEach(() => {
    useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1', name: 'Asha' } as unknown as UserProfile });
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({
      userId: 'u1',
      phoneNumber: '+919876548886',
      email: 'asha@example.com',
      username: 'asha',
    } as never);
    auth.getCurrentUser.mockResolvedValue({ username: 'u1', email: 'asha@example.com', sub: 'u1' });
    auth.listPasskeys.mockResolvedValue([]);
    auth.getPasskeyUserHandle.mockResolvedValue({ userHandle: 'aGFuZGxl', userName: 'u1' });
    enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: false });
    enc.initialize.mockResolvedValue(undefined);
    enc.holdsHistoryKey.mockResolvedValue(false);
    enc.getDeviceOverview.mockResolvedValue({ devices: [], historyStatus: 'holding', currentDeviceId: 'd1' });
    recordSignIn({ username: 'user-u1', sub: 'u1', displayName: 'Asha', hasPasskey: true, passkeyUserHandle: null }, 1_000);
    noteSavedIdentifier('+919876548886');
    noteSavedIdentifier('asha@example.com');
    noteSavedIdentifier('asha');
    noteSavedIdentifier('someone-else');
  });

  async function confirmDelete() {
    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(IdentityApi.getUser).toHaveBeenCalled());
    // Let the identity read (phone, email, username) land in the component's state.
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: /Delete Profile/ }));
    fireEvent.change(screen.getByPlaceholderText('DELETE'), { target: { value: 'DELETE' } });
    // The component signs out 2 s later; keep that timer from firing after the test.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Confirm Delete/ })));
  }

  it('reads the user handle before the delete, then signals an empty accepted list and forgets the identifiers', async () => {
    const order: string[] = [];
    auth.getPasskeyUserHandle.mockImplementation(async () => {
      order.push('handle');
      return { userHandle: 'aGFuZGxl', userName: 'u1' };
    });
    vi.spyOn(ProfileApi, 'delete').mockImplementation(async () => {
      order.push('delete');
      return undefined as never;
    });
    const signalAllAcceptedCredentials = vi.fn(async () => {
      order.push('signal');
    });
    stubSignalApi({ signalAllAcceptedCredentials });

    await confirmDelete();

    expect(ProfileApi.delete).toHaveBeenCalledWith('u1');
    expect(signalAllAcceptedCredentials).toHaveBeenCalledWith({
      rpId: 'onehook.club',
      userId: 'aGFuZGxl',
      allAcceptedCredentialIds: [],
    });
    expect(order).toEqual(['handle', 'delete', 'signal']);
    expect(savedIdentifiers()).toEqual(['someone-else']);
    expect(loadRememberedAccounts().find((a) => a.sub === 'u1')).toBeUndefined();
    expect(screen.getByText(/Profile deletion initiated/)).toBeTruthy();
    vi.clearAllTimers();
  });

  it('does not signal when the delete fails', async () => {
    vi.spyOn(ProfileApi, 'delete').mockRejectedValue(new Error('Could not delete right now'));
    const signalAllAcceptedCredentials = vi.fn().mockResolvedValue(undefined);
    stubSignalApi({ signalAllAcceptedCredentials });
    await confirmDelete();
    expect(signalAllAcceptedCredentials).not.toHaveBeenCalled();
    expect(savedIdentifiers()).toContain('asha');
    expect(screen.getByText('Could not delete right now')).toBeTruthy();
    vi.clearAllTimers();
  });

  it('still succeeds when signalling throws', async () => {
    recordSignIn({ username: 'user-u1', sub: 'u1', passkeyUserHandle: 'cmVtZW1iZXJlZA' }, 2_000);
    vi.spyOn(ProfileApi, 'delete').mockResolvedValue(undefined as never);
    const signalAllAcceptedCredentials = vi.fn(() => {
      throw new Error('provider exploded');
    });
    stubSignalApi({ signalAllAcceptedCredentials });

    await confirmDelete();

    expect(ProfileApi.delete).toHaveBeenCalledWith('u1');
    // The remembered handle is used; Cognito isn't asked.
    expect(auth.getPasskeyUserHandle).not.toHaveBeenCalled();
    expect(signalAllAcceptedCredentials).toHaveBeenCalledWith(expect.objectContaining({ userId: 'cmVtZW1iZXJlZA' }));
    expect(screen.getByText(/Profile deletion initiated/)).toBeTruthy();
    expect(savedIdentifiers()).toEqual(['someone-else']);
    vi.clearAllTimers();
  });

  it('still deletes when the user handle cannot be read', async () => {
    auth.getPasskeyUserHandle.mockRejectedValue(new Error('offline'));
    vi.spyOn(ProfileApi, 'delete').mockResolvedValue(undefined as never);
    const signalAllAcceptedCredentials = vi.fn().mockResolvedValue(undefined);
    stubSignalApi({ signalAllAcceptedCredentials });
    await confirmDelete();
    expect(ProfileApi.delete).toHaveBeenCalledWith('u1');
    expect(signalAllAcceptedCredentials).not.toHaveBeenCalled();
    expect(screen.getByText(/Profile deletion initiated/)).toBeTruthy();
    vi.clearAllTimers();
  });
});

describe('a passkey name is signalled once', () => {
  it('does not signal the same name again for the same account, but does for a new name', async () => {
    window.localStorage.removeItem('oh.passkeyNamesReported.v1');
    const signalCurrentUserDetails = vi.fn().mockResolvedValue(undefined);
    const { signalPasskeyUserDetails } = await import('../lib/passkey-user-details');
    const deps = { api: { signalCurrentUserDetails }, hostname: 'onehook.club' } as never;
    await signalPasskeyUserDetails('aGFuZGxl', 'jamir · +91 ••••• •8886', deps);
    await signalPasskeyUserDetails('aGFuZGxl', 'jamir · +91 ••••• •8886', deps);
    expect(signalCurrentUserDetails).toHaveBeenCalledTimes(1);
    await signalPasskeyUserDetails('aGFuZGxl', 'jamir2 · +91 ••••• •8886', deps);
    expect(signalCurrentUserDetails).toHaveBeenCalledTimes(2);
  });
});

