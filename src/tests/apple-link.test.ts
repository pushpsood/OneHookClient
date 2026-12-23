import { beforeEach, describe, expect, it, vi } from 'vitest';
import { linkAppleAccount } from '../lib/social-link';

const { requestAppleIdToken, linkSocial } = vi.hoisted(() => ({
  requestAppleIdToken: vi.fn(), linkSocial: vi.fn(),
}));
vi.mock('../api/sdk-client', () => ({ sdkClient: { linkSocial } }));
vi.mock('../lib/apple-identity', () => ({ requestAppleIdToken }));
vi.mock('../utils/env.config', () => ({
  appleServicesId: 'club.onehook.services.gamma',
  appleRedirectUri: 'https://onehook.club',
}));

describe('authenticated Apple linking', () => {
  beforeEach(() => vi.clearAllMocks());

  it('passes the token and one-time code together to the current member link endpoint', async () => {
    requestAppleIdToken.mockResolvedValue({ idToken: 'identity', authorizationCode: 'one-time' });
    await linkAppleAccount();
    expect(requestAppleIdToken).toHaveBeenCalledWith('club.onehook.services.gamma', 'https://onehook.club');
    expect(linkSocial).toHaveBeenCalledWith({ provider: 'APPLE', identityToken: 'identity', authorizationCode: 'one-time' });
  });

  it('never calls the link endpoint when the popup fails', async () => {
    requestAppleIdToken.mockRejectedValue(new Error('Apple sign-in was cancelled.'));
    await expect(linkAppleAccount()).rejects.toThrow('cancelled');
    expect(linkSocial).not.toHaveBeenCalled();
  });
});
