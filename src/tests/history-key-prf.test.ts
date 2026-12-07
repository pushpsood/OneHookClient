import { describe, it, expect, afterEach } from 'vitest';
import { openHistoryKeyFromPrf, sealHistoryKeyToPrf } from '../lib/history-key-prf';
import { peekSignInPrf, prfFromCredential, rememberSignInPrf, takeSignInPrf, withPrfCapture } from '../lib/sign-in-prf';

// The SAME vector is checked by iOS (HistoryKeyPRFTests) and Android (HistoryKeyPrfTest): a passkey
// copy made on any platform opens on every other.
const V = {
  "keyId": "ahk-vector-1",
  "prfOutput": "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=",
  "nonce": "oKGio6Slpqeoqaqr",
  "pkcs8": "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgJ9kxcLB4TFId6hV/iavzmWyOIIc/mKTlTcIjam7Mb4ihRANCAASvpqRXLd3qNyDjT2IfW8hK3iVVM/Oue3Zlas5/uQWLKLPn2zI4wtMmHK8K2hRZh1c0YQmeAdTjaP4rUo3Xu7qW",
  "wrappedKey": "oKGio6SlpqeoqaqrBI2oAQ7PTbuWeGzlWw+wcOrNnbp7G5SxS4JMdzl+dWEsnsZpSPPBDOG4lIxfcQMrMRYJTgbiU/MDW+96reWUT43/xafxZyn7ODhcoU+6ZsP3S0WyK59EAtnL8TzpELDtJxxGAG41ngbhgKnAPTRh5AIf8pXfgCazWCXdcE/36miW/DC/k5FCneJeZzXXQ/pLD2k+fT6xAja2GA==",
  "roundTrip": true
};
const b = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

afterEach(() => rememberSignInPrf(null));

describe('passkey (PRF) copy of the history key: one format everywhere', () => {
  it('matches the shared vector byte for byte, and opens it', async () => {
    expect(await sealHistoryKeyToPrf(b(V.pkcs8), V.keyId, b(V.prfOutput), b(V.nonce))).toBe(V.wrappedKey);
    expect(await openHistoryKeyFromPrf(V.wrappedKey, V.keyId, b(V.prfOutput))).toEqual(b(V.pkcs8));
  });

  it('refuses another passkey or another epoch key', async () => {
    const other = new Uint8Array(32).fill(9);
    await expect(openHistoryKeyFromPrf(V.wrappedKey, V.keyId, other)).rejects.toBeTruthy();
    await expect(openHistoryKeyFromPrf(V.wrappedKey, 'other-key', b(V.prfOutput))).rejects.toBeTruthy();
  });
});

describe('PRF in the sign-in prompt', () => {
  function fakeCredential(id: number[], prf?: Uint8Array) {
    return {
      rawId: new Uint8Array(id).buffer,
      getClientExtensionResults: () => (prf ? { prf: { results: { first: prf.buffer } } } : {}),
    } as unknown as PublicKeyCredential;
  }

  it('adds prf to the request Amplify makes and keeps the value until the unlock takes it', async () => {
    let seen: CredentialRequestOptions | undefined;
    const creds = {
      get: async (o?: CredentialRequestOptions) => {
        seen = o;
        return fakeCredential([1, 2, 3], new Uint8Array(32).fill(7));
      },
    } as unknown as CredentialsContainer;
    await withPrfCapture(() => creds.get({ publicKey: { challenge: new Uint8Array(1) } as PublicKeyCredentialRequestOptions }), creds);
    expect((seen?.publicKey?.extensions as { prf?: unknown })?.prf).toBeTruthy();
    expect(peekSignInPrf('AQID')).toEqual(new Uint8Array(32).fill(7));
    const taken = takeSignInPrf();
    expect(taken?.credentialId).toBe('AQID');
    expect(takeSignInPrf()).toBeNull(); // taken once
  });

  it('captures nothing when the passkey returned no PRF (e.g. some QR sign-ins)', () => {
    expect(prfFromCredential(fakeCredential([1]))).toBeNull();
    expect(prfFromCredential(fakeCredential([1], new Uint8Array(8)))).toBeNull();
  });

  it('drops a value older than five minutes', () => {
    rememberSignInPrf({ credentialId: 'x', secret: new Uint8Array(32), at: 0 });
    expect(takeSignInPrf(10 * 60_000)).toBeNull();
  });

  it('also reads the key stored in the passkey at sign-in, asks for storage at creation, and never passes either on', async () => {
    let seenGet: CredentialRequestOptions | undefined;
    let seenCreate: CredentialCreationOptions | undefined;
    const blob = new TextEncoder().encode('stored');
    const withBlob = {
      rawId: new Uint8Array([4, 5]).buffer,
      getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(32).fill(3).buffer } }, largeBlob: { blob: blob.buffer }, credProps: { rk: true } }),
    } as unknown as PublicKeyCredential;
    const creds = {
      get: async (o?: CredentialRequestOptions) => {
        seenGet = o;
        return withBlob;
      },
      create: async (o?: CredentialCreationOptions) => {
        seenCreate = o;
        return { rawId: new Uint8Array([6]).buffer, getClientExtensionResults: () => ({ largeBlob: { supported: true } }) } as unknown as PublicKeyCredential;
      },
    } as unknown as CredentialsContainer;
    let passedOn: Record<string, unknown> | undefined;
    await withPrfCapture(async () => {
      const got = (await creds.get({ publicKey: { challenge: new Uint8Array(1) } })) as PublicKeyCredential;
      passedOn = got.getClientExtensionResults() as Record<string, unknown>;
      await creds.create({ publicKey: {} as PublicKeyCredentialCreationOptions });
    }, creds);
    expect(seenGet?.publicKey?.extensions).toMatchObject({ largeBlob: { read: true }, prf: { eval: {} } });
    expect(seenCreate?.publicKey?.extensions).toMatchObject({ largeBlob: { support: 'preferred' } });
    // What Amplify serializes for Cognito keeps credProps but not the PRF value or the stored key.
    expect(passedOn).toEqual({ credProps: { rk: true } });
    const taken = takeSignInPrf();
    expect(taken?.credentialId).toBe('BAU');
    expect(taken?.blob).toEqual(blob);
  });
});
