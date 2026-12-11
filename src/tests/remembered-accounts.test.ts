// @vitest-environment jsdom
/**
 * Remembered accounts (lib/remembered-accounts.ts, lib/remember-signed-in-account.ts,
 * lib/passkey-account-picker.ts): what is saved after a sign-in (identifiers only, never a token), how
 * the passkey fields are learned (ListWebAuthnCredentials + StartWebAuthnRegistration, never Complete),
 * most-recently-used ordering with a cap of 5, forgetting, and how "Use a different passkey" resolves
 * the account from a discoverable assertion's user handle.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const amplify = vi.hoisted(() => ({
  fetchAuthSession: vi.fn(),
  listWebAuthnCredentials: vi.fn(),
  associateWebAuthnCredential: vi.fn(),
}));
vi.mock('aws-amplify', () => ({ Amplify: { configure: vi.fn() } }));
vi.mock('aws-amplify/auth', () => ({
  associateWebAuthnCredential: amplify.associateWebAuthnCredential,
  confirmResetPassword: vi.fn(),
  confirmSignIn: vi.fn(),
  confirmUserAttribute: vi.fn(),
  deleteWebAuthnCredential: vi.fn(),
  fetchAuthSession: amplify.fetchAuthSession,
  fetchUserAttributes: vi.fn(),
  listWebAuthnCredentials: amplify.listWebAuthnCredentials,
  resetPassword: vi.fn(),
  signIn: vi.fn(),
  signInWithRedirect: vi.fn(),
  signOut: vi.fn(),
  updateUserAttribute: vi.fn(),
}));

import { initializeCognitoAuth } from '../lib/cognito-auth';
import {
  MAX_REMEMBERED_ACCOUNTS,
  REMEMBERED_ACCOUNTS_KEY,
  forgetRememberedAccount,
  loadRememberedAccounts,
  maskPhone,
  recordSignIn,
  resolvePasskeyAccount,
  updateRememberedAccount,
  userHandleFromCreationOptions,
  usernameFromUserHandle,
} from '../lib/remembered-accounts';
import { rememberPasskeyCount, rememberSignedInAccount, type RememberAuth } from '../lib/remember-signed-in-account';
import { choosePasskeyAccount, PASSKEY_RP_ID } from '../lib/passkey-account-picker';
import { toBase64Url } from '../lib/passkey-blob';

const ENDPOINT = 'https://cognito-idp.ap-south-1.amazonaws.com';
const ID_TOKEN = 'eyJ.id-token-secret.sig';
const ACCESS_TOKEN = 'eyJ.access-token-secret.sig';
const HANDLE = toBase64Url(new TextEncoder().encode('handle-bytes-for-asha'));

const service = initializeCognitoAuth({
  userPoolId: 'ap-south-1_pool',
  clientId: 'client-id',
  region: 'ap-south-1',
  endpoint: ENDPOINT,
  cognitoDomain: '',
  cognitoRedirectSignIn: '',
  cognitoRedirectSignOut: '',
});

function session(claims: Record<string, unknown> = {}) {
  return {
    tokens: {
      idToken: {
        toString: () => ID_TOKEN,
        payload: {
          sub: 'sub-asha',
          'cognito:username': 'user-asha',
          phone_number: '+919876548886',
          name: 'Asha',
          ...claims,
        },
      },
      accessToken: { toString: () => ACCESS_TOKEN, payload: { sub: 'sub-asha' } },
    },
  };
}

const fetchMock = vi.fn();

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
});

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  amplify.fetchAuthSession.mockResolvedValue(session());
  amplify.listWebAuthnCredentials.mockResolvedValue({ credentials: [{ credentialId: 'cred-1' }] });
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      CredentialCreationOptions: {
        challenge: 'c2VydmVyLWNoYWxsZW5nZQ',
        rp: { id: 'onehook.club', name: 'OneHook' },
        user: { id: HANDLE, name: 'user-asha', displayName: 'user-asha' },
      },
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const stored = () => window.localStorage.getItem(REMEMBERED_ACCOUNTS_KEY) ?? '';

describe('saving the account after sign-in', () => {
  it('stores identifiers only, never a token, under a versioned key', async () => {
    const entry = await rememberSignedInAccount(service, 1_000);
    expect(entry?.username).toBe('user-asha');

    const raw = stored();
    expect(raw).not.toContain(ID_TOKEN);
    expect(raw).not.toContain(ACCESS_TOKEN);
    expect(raw).not.toMatch(/token|password|secret|challenge/i);
    const [saved] = JSON.parse(raw);
    expect(Object.keys(saved).sort()).toEqual(
      ['displayName', 'hasPasskey', 'hiddenFromSignIn', 'lastUsedAt', 'maskedPhone', 'passkeyUserHandle', 'sub', 'username'].sort()
    );
    expect(saved).toEqual({
      username: 'user-asha',
      sub: 'sub-asha',
      displayName: 'Asha',
      maskedPhone: '+91 ••••• •8886',
      hasPasskey: true,
      hiddenFromSignIn: false,
      passkeyUserHandle: HANDLE,
      lastUsedAt: 1_000,
    });
  });

  it('learns hasPasskey from ListWebAuthnCredentials and the user handle from StartWebAuthnRegistration only', async () => {
    await rememberSignedInAccount(service, 1_000);
    expect(amplify.listWebAuthnCredentials).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers['X-Amz-Target']).toBe('AWSCognitoIdentityProviderService.StartWebAuthnRegistration');
    expect(JSON.parse(init.body)).toEqual({ AccessToken: ACCESS_TOKEN });
    // No passkey is created: Amplify's registration (which would call Complete) is never used.
    expect(amplify.associateWebAuthnCredential).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([, i]) => String(i.headers['X-Amz-Target']).includes('Complete'))).toBe(false);
  });

  it('marks no passkey when the account has none, and does not ask for the handle again once known', async () => {
    amplify.listWebAuthnCredentials.mockResolvedValue({ credentials: [] });
    await rememberSignedInAccount(service, 1_000);
    expect(loadRememberedAccounts()[0]).toMatchObject({ hasPasskey: false, passkeyUserHandle: HANDLE });

    fetchMock.mockClear();
    await rememberSignedInAccount(service, 2_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a failed passkey lookup leaves the stored fields as they were', async () => {
    recordSignIn({ username: 'user-asha', sub: 'sub-asha', hasPasskey: true, passkeyUserHandle: null }, 500);
    amplify.listWebAuthnCredentials.mockRejectedValue(new Error('network'));
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });

    await rememberSignedInAccount(service, 1_000);
    expect(loadRememberedAccounts()[0]).toMatchObject({ hasPasskey: true, passkeyUserHandle: null, lastUsedAt: 1_000 });
  });

  it('keeps a stored display name when the ID token has none, and works for any sign-in method', async () => {
    recordSignIn({ username: 'user-asha', sub: 'sub-asha', displayName: 'Asha from profile' }, 500);
    const auth: RememberAuth = {
      getSignedInAccount: async () => ({ username: 'user-asha', sub: 'sub-asha', phoneNumber: null, name: null }),
      listPasskeys: async () => [],
      getPasskeyUserHandle: async () => null,
    };
    await rememberSignedInAccount(auth, 1_000);
    expect(loadRememberedAccounts()[0]).toMatchObject({ displayName: 'Asha from profile', maskedPhone: null });
  });

  it('does nothing without a session', async () => {
    amplify.fetchAuthSession.mockResolvedValue({ tokens: undefined });
    expect(await rememberSignedInAccount(service)).toBeNull();
    expect(stored()).toBe('');
  });

  it('drops anything but the known fields when reading storage', () => {
    window.localStorage.setItem(
      REMEMBERED_ACCOUNTS_KEY,
      JSON.stringify([{ username: 'u', sub: 's', lastUsedAt: 1, accessToken: 'leak', idToken: 'leak' }, { junk: true }, 'x'])
    );
    const list = loadRememberedAccounts();
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('leak');
  });
});

describe('ordering, cap and updates', () => {
  it('keeps at most 5, most recently used first, and moves a re-used account to the front', () => {
    for (let i = 1; i <= 6; i += 1) recordSignIn({ username: `user-${i}`, sub: `sub-${i}` }, i * 1_000);
    let list = loadRememberedAccounts();
    expect(MAX_REMEMBERED_ACCOUNTS).toBe(5);
    expect(list.map((a) => a.sub)).toEqual(['sub-6', 'sub-5', 'sub-4', 'sub-3', 'sub-2']);

    recordSignIn({ username: 'user-3', sub: 'sub-3' }, 10_000);
    list = loadRememberedAccounts();
    expect(list.map((a) => a.sub)).toEqual(['sub-3', 'sub-6', 'sub-5', 'sub-4', 'sub-2']);
  });

  it('updates in place without reordering, and never re-creates a forgotten account', () => {
    recordSignIn({ username: 'a', sub: 'sub-a' }, 1_000);
    recordSignIn({ username: 'b', sub: 'sub-b' }, 2_000);
    rememberPasskeyCount('sub-a', 2);
    expect(loadRememberedAccounts().map((a) => [a.sub, a.hasPasskey])).toEqual([
      ['sub-b', false],
      ['sub-a', true],
    ]);
    rememberPasskeyCount('sub-a', 0);
    expect(loadRememberedAccounts()[1].hasPasskey).toBe(false);

    forgetRememberedAccount('sub-a');
    expect(updateRememberedAccount('sub-a', { hasPasskey: true })).toBeNull();
    expect(loadRememberedAccounts().map((a) => a.sub)).toEqual(['sub-b']);

    // By username too; the key is removed once the list is empty.
    forgetRememberedAccount('b');
    expect(window.localStorage.getItem(REMEMBERED_ACCOUNTS_KEY)).toBeNull();
  });

  it('masks the phone number to the calling code and last four digits', () => {
    expect(maskPhone('+919876548886')).toBe('+91 ••••• •8886');
    expect(maskPhone('+14155550123')).toBe('+1 ••• ••• 0123');
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone('not a phone')).toBeNull();
  });

  it('reads user.id and user.name from Cognito creation options', () => {
    expect(userHandleFromCreationOptions({ CredentialCreationOptions: { user: { id: 'YWJj', name: 'n' } } })).toEqual({
      userHandle: 'YWJj',
      userName: 'n',
    });
    expect(userHandleFromCreationOptions({ CredentialCreationOptions: JSON.stringify({ user: { id: 'YWJj' } }) })).toEqual({
      userHandle: 'YWJj',
      userName: null,
    });
    expect(userHandleFromCreationOptions({})).toBeNull();
  });
});

describe('"Use a different passkey" account resolution', () => {
  const remembered = () => {
    recordSignIn({ username: 'user-asha', sub: 'sub-asha', hasPasskey: true, passkeyUserHandle: HANDLE }, 1_000);
    return loadRememberedAccounts();
  };
  const handleOf = (text: string) => toBase64Url(new TextEncoder().encode(text));

  it('1. a remembered account with that user handle wins', () => {
    const accounts = remembered();
    expect(resolvePasskeyAccount(HANDLE, accounts)).toMatchObject({ kind: 'remembered', username: 'user-asha' });
    // Any base64 spelling of the same handle matches.
    expect(resolvePasskeyAccount(`${HANDLE.replace(/-/g, '+').replace(/_/g, '/')}==`, accounts).kind).toBe('remembered');
  });

  it("2. else Cognito's handle (the account id) for the backend, never sent to Cognito as a username", () => {
    expect(usernameFromUserHandle(handleOf('8c1f2e3a-1111-2222-3333-444455556666'))).toBe(
      '8c1f2e3a-1111-2222-3333-444455556666'
    );
    expect(resolvePasskeyAccount(handleOf('8c1f2e3a-1111-2222-3333-444455556666'), remembered())).toEqual({
      kind: 'account_id',
      sub: '8c1f2e3a-1111-2222-3333-444455556666',
    });
    // Not an account id: no OneHook passkey.
    expect(resolvePasskeyAccount(handleOf('someone.else@x'), remembered())).toEqual({ kind: 'unknown' });
  });

  it("maps Cognito's handle (the account id) to a remembered account", () => {
    recordSignIn({ username: 'user-jamir', sub: 'd1d3ed5a-50d1-7029-14ba-0ded0c6cc82a', hasPasskey: true }, 2_000);
    const accounts = loadRememberedAccounts();
    expect(resolvePasskeyAccount(handleOf('d1d3ed5a-50d1-7029-14ba-0ded0c6cc82a'), accounts)).toMatchObject({
      kind: 'remembered',
      username: 'user-jamir',
    });
  });

  it('3. else unknown (random bytes, spaces, too long, or no handle)', () => {
    const accounts = remembered();
    expect(resolvePasskeyAccount(toBase64Url(new Uint8Array([0xff, 0xfe, 0x00, 0x81])), accounts).kind).toBe('unknown');
    expect(resolvePasskeyAccount(handleOf('has space'), accounts).kind).toBe('unknown');
    expect(resolvePasskeyAccount(handleOf('a'.repeat(129)), accounts).kind).toBe('unknown');
    expect(resolvePasskeyAccount(null, accounts).kind).toBe('unknown');
  });

  it('runs one discoverable assertion for onehook.club and reads only its user handle', async () => {
    const get = vi.fn().mockResolvedValue({
      rawId: new Uint8Array([1, 2, 3]).buffer,
      response: {
        userHandle: new TextEncoder().encode('handle-bytes-for-asha').buffer,
        signature: new Uint8Array([9, 9]).buffer,
      },
    });
    const result = await choosePasskeyAccount(remembered(), { credentials: { get } });
    expect(result).toMatchObject({
      kind: 'remembered',
      username: 'user-asha',
      userHandle: HANDLE,
      credentialId: toBase64Url(new Uint8Array([1, 2, 3])),
    });

    expect(get).toHaveBeenCalledTimes(1);
    const options = get.mock.calls[0][0];
    expect(options.mediation).toBeUndefined();
    expect(options.publicKey.rpId).toBe(PASSKEY_RP_ID);
    expect(PASSKEY_RP_ID).toBe('onehook.club');
    expect(options.publicKey.userVerification).toBe('required');
    expect(options.publicKey.allowCredentials).toEqual([]);
    expect(new Uint8Array(options.publicKey.challenge)).toHaveLength(32);
    // The assertion is never sent anywhere.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('propagates a cancelled prompt and reports a browser without WebAuthn', async () => {
    const cancelled = Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
    await expect(choosePasskeyAccount([], { credentials: { get: vi.fn().mockRejectedValue(cancelled) } })).rejects.toBe(
      cancelled
    );
    await expect(
      choosePasskeyAccount([], { credentials: {} as unknown as Pick<CredentialsContainer, 'get'> })
    ).rejects.toThrow(/can’t use passkeys/);
  });
});
