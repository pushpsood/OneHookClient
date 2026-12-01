// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Linking Google on the web: with the stage's own web client the app sends Google's AUTHORIZATION CODE
 * (the backend exchanges it and keeps a revocable grant); otherwise it falls back to the ID token.
 */

const { linkSocial, linkGoogleWithAuthorizationCode, requestGoogleIdToken, requestGoogleAuthorizationCode, flags } =
  vi.hoisted(() => ({
    linkSocial: vi.fn(),
    linkGoogleWithAuthorizationCode: vi.fn(),
    requestGoogleIdToken: vi.fn(),
    requestGoogleAuthorizationCode: vi.fn(),
    flags: { codeFlow: true },
  }));

vi.mock('../api/identity', () => ({ IdentityApi: { linkSocial, linkGoogleWithAuthorizationCode } }));
vi.mock('../lib/google-identity', () => ({ requestGoogleIdToken, requestGoogleAuthorizationCode }));
vi.mock('../utils/env.config', () => ({
  googleClientId: 'web-client.apps.googleusercontent.com',
  get googleLinkUsesCodeFlow() {
    return flags.codeFlow;
  },
}));

import { linkGoogleAccount } from '../lib/social-link';

afterEach(() => vi.clearAllMocks());

describe('linkGoogleAccount', () => {
  it("sends Google's authorization code with the stage's own web client", async () => {
    flags.codeFlow = true;
    requestGoogleAuthorizationCode.mockResolvedValue('4/code');

    await linkGoogleAccount();

    expect(requestGoogleAuthorizationCode).toHaveBeenCalledWith('web-client.apps.googleusercontent.com');
    expect(linkGoogleWithAuthorizationCode).toHaveBeenCalledWith('4/code');
    expect(requestGoogleIdToken).not.toHaveBeenCalled();
    expect(linkSocial).not.toHaveBeenCalled();
  });

  it('falls back to the ID token with a client whose secret the backend does not hold', async () => {
    flags.codeFlow = false;
    requestGoogleIdToken.mockResolvedValue('id-token');

    await linkGoogleAccount();

    expect(linkSocial).toHaveBeenCalledWith('GOOGLE', 'id-token');
    expect(requestGoogleAuthorizationCode).not.toHaveBeenCalled();
  });

  it('links nothing when the member cancels', async () => {
    flags.codeFlow = true;
    requestGoogleAuthorizationCode.mockRejectedValue(new Error('Google sign-in was cancelled.'));
    await expect(linkGoogleAccount()).rejects.toThrow('cancelled');
    expect(linkGoogleWithAuthorizationCode).not.toHaveBeenCalled();
  });
});
