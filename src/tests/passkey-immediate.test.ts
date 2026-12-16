/**
 * Chrome's Immediate UI mode for "Sign in" (lib/passkey-immediate.ts): the capability check, the
 * request rewrite (uiMode 'immediate', no allowCredentials) and the temporary navigator.credentials.get
 * override, which must always be restored. Also the remembered-account match used when the browser has
 * no Immediate UI mode (lib/remembered-accounts.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { supportsImmediatePasskey, toImmediateRequest, withImmediateMediation } from '../lib/passkey-immediate';
import { isCognitoUsername, maskPhone, rememberedPasskeyAccountFor, type RememberedAccount } from '../lib/remembered-accounts';

function setPublicKeyCredential(value: unknown) {
  Object.defineProperty(globalThis, 'PublicKeyCredential', { configurable: true, writable: true, value });
}

afterEach(() => setPublicKeyCredential(undefined));

const cognitoRequest = (): CredentialRequestOptions => ({
  publicKey: {
    challenge: new Uint8Array([1, 2, 3]),
    rpId: 'onehook.club',
    userVerification: 'required',
    timeout: 60_000,
    allowCredentials: [{ type: 'public-key', id: new Uint8Array([9]) }],
  },
});

describe('supportsImmediatePasskey', () => {
  it('is true only when getClientCapabilities reports immediateGet === true', async () => {
    setPublicKeyCredential({ getClientCapabilities: async () => ({ immediateGet: true, conditionalGet: true }) });
    expect(await supportsImmediatePasskey()).toBe(true);
  });

  it.each([
    ['no PublicKeyCredential', undefined],
    ['no getClientCapabilities', {}],
    ['getClientCapabilities not a function', { getClientCapabilities: true }],
    [
      'getClientCapabilities throws',
      {
        getClientCapabilities: () => {
          throw new TypeError('nope');
        },
      },
    ],
    ['getClientCapabilities rejects', { getClientCapabilities: () => Promise.reject(new Error('nope')) }],
    ['capabilities missing', { getClientCapabilities: async () => undefined }],
    ['immediateGet false', { getClientCapabilities: async () => ({ immediateGet: false }) }],
    ['immediateGet absent', { getClientCapabilities: async () => ({ conditionalGet: true }) }],
    ['immediateGet not a boolean', { getClientCapabilities: async () => ({ immediateGet: 'true' }) }],
  ])('%s: false', async (_label, value) => {
    setPublicKeyCredential(value);
    expect(await supportsImmediatePasskey()).toBe(false);
  });
});

describe('toImmediateRequest', () => {
  it('sets uiMode, drops allowCredentials and signal, keeps the rest', () => {
    const signal = new AbortController().signal;
    const options = { ...cognitoRequest(), signal };
    const immediate = toImmediateRequest(options) as CredentialRequestOptions & { uiMode?: string };
    expect(immediate.uiMode).toBe('immediate');
    expect(immediate).not.toHaveProperty('signal');
    expect(immediate.publicKey).not.toHaveProperty('allowCredentials');
    expect(immediate.publicKey).toEqual({
      challenge: new Uint8Array([1, 2, 3]),
      rpId: 'onehook.club',
      userVerification: 'required',
      timeout: 60_000,
    });
    // The caller's options are not modified.
    expect(options.publicKey?.allowCredentials).toHaveLength(1);
    expect(options).not.toHaveProperty('uiMode');
  });

  it('leaves a non-passkey request and no options unchanged', () => {
    const password = { password: true } as CredentialRequestOptions;
    expect(toImmediateRequest(password)).toBe(password);
    expect(toImmediateRequest(undefined)).toBeUndefined();
  });
});

describe('withImmediateMediation', () => {
  it('turns the get made inside into an immediate request and restores get after success', async () => {
    const original = vi.fn().mockResolvedValue({ type: 'public-key' });
    const container = { get: original } as unknown as CredentialsContainer;
    const result = await withImmediateMediation(async () => {
      expect(container.get).not.toBe(original);
      await container.get(cognitoRequest());
      return 'signed-in';
    }, container);
    expect(result).toBe('signed-in');
    expect(original).toHaveBeenCalledTimes(1);
    const request = original.mock.calls[0][0];
    expect(request.uiMode).toBe('immediate');
    expect(request.publicKey).not.toHaveProperty('allowCredentials');
    expect(request.publicKey.challenge).toEqual(new Uint8Array([1, 2, 3]));
    expect(original.mock.contexts[0]).toBe(container);
    expect(container.get).toBe(original);
  });

  it('restores get after the browser rejects (NotAllowedError) and rethrows', async () => {
    const notAllowed = Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });
    const original = vi.fn().mockRejectedValue(notAllowed);
    const container = { get: original } as unknown as CredentialsContainer;
    await expect(withImmediateMediation(() => container.get(cognitoRequest()), container)).rejects.toBe(notAllowed);
    expect(original.mock.calls[0][0].uiMode).toBe('immediate');
    expect(container.get).toBe(original);
  });

  it('restores get when the wrapped call fails before or without any get', async () => {
    const original = vi.fn();
    const container = { get: original } as unknown as CredentialsContainer;
    await expect(
      withImmediateMediation(async () => {
        throw new Error('InitiateAuth failed');
      }, container)
    ).rejects.toThrow('InitiateAuth failed');
    expect(original).not.toHaveBeenCalled();
    expect(container.get).toBe(original);
  });

  it('with get on the prototype (as in browsers), leaves no own property behind', async () => {
    const calls: unknown[] = [];
    class FakeContainer {
      get(options?: CredentialRequestOptions) {
        calls.push(options);
        return Promise.resolve(null);
      }
    }
    const container = new FakeContainer() as unknown as CredentialsContainer;
    await withImmediateMediation(() => container.get(cognitoRequest()), container);
    expect((calls[0] as { uiMode?: string }).uiMode).toBe('immediate');
    expect(Object.prototype.hasOwnProperty.call(container, 'get')).toBe(false);
    expect(container.get).toBe(FakeContainer.prototype.get);
    await expect(
      withImmediateMediation(() => Promise.reject(new Error('x')), container)
    ).rejects.toThrow('x');
    expect(Object.prototype.hasOwnProperty.call(container, 'get')).toBe(false);
  });

  it('just runs the call when there is no credentials container', async () => {
    expect(await withImmediateMediation(async () => 42, undefined)).toBe(42);
  });
});

describe('rememberedPasskeyAccountFor', () => {
  const account = (patch: Partial<RememberedAccount>): RememberedAccount => ({
    username: 'ab'.repeat(32),
    sub: 'sub-1',
    displayName: 'Asha',
    maskedPhone: maskPhone('+919876548886'),
    hasPasskey: true,
    passkeyUserHandle: null,
    lastUsedAt: 1,
    ...patch,
  });

  it('matches a remembered account with a passkey for the same phone number', () => {
    const asha = account({});
    expect(rememberedPasskeyAccountFor('+919876548886', [asha])).toBe(asha);
  });

  it('does not match without a passkey, for another number, or with nothing remembered', () => {
    expect(rememberedPasskeyAccountFor('+919876548886', [account({ hasPasskey: false })])).toBeNull();
    expect(rememberedPasskeyAccountFor('+919876541234', [account({})])).toBeNull();
    expect(rememberedPasskeyAccountFor('+14155550123', [account({})])).toBeNull();
    expect(rememberedPasskeyAccountFor('+919876548886', [])).toBeNull();
  });

  it('matches only an account remembered under a Cognito username (64 hex characters)', () => {
    expect(rememberedPasskeyAccountFor('+919876548886', [account({ username: 'opaque-1' })])).toBeNull();
    expect(rememberedPasskeyAccountFor('+919876548886', [account({ username: '+919876548886' })])).toBeNull();
    expect(rememberedPasskeyAccountFor('+919876548886', [account({ username: 'ab'.repeat(31) })])).toBeNull();
    expect(isCognitoUsername('AB'.repeat(32))).toBe(true);
    expect(isCognitoUsername('1b0e6f7e-1111-4222-8333-944445555666')).toBe(false);
  });

  it('never matches an email (it is not stored)', () => {
    expect(rememberedPasskeyAccountFor('asha@onehook.club', [account({ maskedPhone: null })])).toBeNull();
    expect(rememberedPasskeyAccountFor('asha@onehook.club', [account({})])).toBeNull();
  });
});

describe('supportsCredentialHints', () => {
  it('is true for Chromium 128+ only', async () => {
    const { supportsCredentialHints } = await import('../lib/passkey-immediate');
    const ua = (userAgent: string) => supportsCredentialHints({ userAgent });
    expect(ua('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toBe(true);
    expect(ua('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0')).toBe(true);
    expect(ua('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36')).toBe(false);
    expect(ua('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15')).toBe(false);
    expect(ua('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(ua('Mozilla/5.0 (Macintosh; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe(false);
    expect(supportsCredentialHints({ userAgentData: { brands: [{ brand: 'Chromium', version: '131' }] } })).toBe(true);
  });
});

