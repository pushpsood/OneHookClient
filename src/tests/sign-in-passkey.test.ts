import { describe, expect, it, vi } from 'vitest';
import {
  peekSignInCredentialId,
  rememberSignInPasskey,
  takeCreatedPasskey,
  takeSignInPasskey,
  withPasskeyCapture,
} from '../lib/sign-in-passkey';
import { readPasskey, writePasskey } from '../lib/passkey-blob';

/**
 * The passkey requests (OneHookBackend docs/history-restore-plan.md §11): sign-in asks for
 * `largeBlob: {read: true}` only, creation for `largeBlob: {support: "preferred"}` only, no `prf`
 * anywhere; the stored key never reaches what Amplify sends to Cognito; a sign-in that fails with
 * NotAllowedError is tried once more without extensions.
 */

function assertion(results: Record<string, unknown>, rawId = new Uint8Array([1, 2, 3])) {
  return { rawId: rawId.buffer, getClientExtensionResults: () => results };
}

function container(get: (o?: CredentialRequestOptions) => Promise<unknown>, create?: (o?: CredentialCreationOptions) => Promise<unknown>) {
  return { get, create: create ?? vi.fn() } as unknown as CredentialsContainer;
}

describe('sign-in capture', () => {
  it('asks for largeBlob read only, keeps the stored key in memory and hides it from Amplify', async () => {
    const blob = new Uint8Array([9, 9]);
    const get = vi.fn(async (_o?: CredentialRequestOptions) => assertion({ largeBlob: { blob }, credProps: { rk: true } }));
    const creds = container(get);
    let seenByAmplify: Record<string, unknown> | undefined;
    await withPasskeyCapture(async () => {
      const cred = (await creds.get({ publicKey: { challenge: new Uint8Array(1), extensions: { appid: 'x' } } as never })) as PublicKeyCredential;
      seenByAmplify = cred.getClientExtensionResults() as Record<string, unknown>;
    }, creds);

    expect(get.mock.calls[0][0]?.publicKey?.extensions).toEqual({ appid: 'x', largeBlob: { read: true } });
    expect(seenByAmplify).toEqual({ credProps: { rk: true } });
    expect(peekSignInCredentialId()).toBe('AQID');
    const taken = takeSignInPasskey();
    expect(taken).toMatchObject({ credentialId: 'AQID', blob });
    expect(takeSignInPasskey()).toBeNull(); // taken once
  });

  it('drops a capture older than five minutes', () => {
    rememberSignInPasskey({ credentialId: 'c', blob: null, at: 0 });
    expect(takeSignInPasskey(10 * 60_000)).toBeNull();
  });

  it('retries a failed sign-in once without extensions', async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
      .mockResolvedValueOnce(assertion({}));
    const creds = container(get);
    await withPasskeyCapture(() => creds.get({ publicKey: { challenge: new Uint8Array(1) } as never }), creds);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[0][0].publicKey.extensions).toEqual({ largeBlob: { read: true } });
    expect(get.mock.calls[1][0].publicKey).not.toHaveProperty('extensions');
  });

  it('does not retry other failures, and a second NotAllowedError propagates', async () => {
    const abort = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' }));
    let creds = container(abort);
    await expect(withPasskeyCapture(() => creds.get({ publicKey: { challenge: new Uint8Array(1) } as never }), creds)).rejects.toThrow();
    expect(abort).toHaveBeenCalledTimes(1);

    const denied = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { name: 'NotAllowedError' }));
    creds = container(denied);
    await expect(withPasskeyCapture(() => creds.get({ publicKey: { challenge: new Uint8Array(1) } as never }), creds)).rejects.toThrow();
    expect(denied).toHaveBeenCalledTimes(2);
  });

  it('creation asks for largeBlob support only and reports whether the provider can store data', async () => {
    const create = vi.fn(async (_o?: CredentialCreationOptions) => assertion({ largeBlob: { supported: false } }, new Uint8Array([4])));
    const creds = container(vi.fn(), create);
    await withPasskeyCapture(() => creds.create({ publicKey: { challenge: new Uint8Array(1) } as never }), creds);
    expect(create.mock.calls[0][0]?.publicKey?.extensions).toEqual({ largeBlob: { support: 'preferred' } });
    expect(takeCreatedPasskey()).toEqual({ credentialId: 'BA', largeBlobSupported: false });
  });
});

describe('readPasskey / writePasskey', () => {
  it('never prompts with an empty list', async () => {
    const get = vi.fn();
    vi.stubGlobal('navigator', { credentials: { get } });
    expect(await readPasskey([])).toBeNull();
    expect((await writePasskey([], new Uint8Array(1))).result).toBe('failed');
    expect(get).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('reads with largeBlob only, limited to the given passkeys', async () => {
    const get = vi.fn(async () => assertion({ largeBlob: { blob: new Uint8Array([5]) } }));
    vi.stubGlobal('navigator', { credentials: { get } });
    expect(await readPasskey(['AQID'])).toEqual({ credentialId: 'AQID', blob: new Uint8Array([5]) });
    const options = (get.mock.calls[0] as unknown as [CredentialRequestOptions])[0].publicKey!;
    expect(options.extensions).toEqual({ largeBlob: { read: true } });
    expect(options.allowCredentials).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});
