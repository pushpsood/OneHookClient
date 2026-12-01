// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestGoogleAuthorizationCode } from '../lib/google-identity';

/** Google Identity Services' popup code client, as the web uses it to link Google. */

type CodeClientOptions = {
  client_id: string;
  scope: string;
  ux_mode: string;
  select_account?: boolean;
  callback: (response: { code?: string; error?: string }) => void;
  error_callback?: (error: { type?: string }) => void;
};

function installGis(onRequest: (options: CodeClientOptions) => void) {
  const initCodeClient = vi.fn((options: CodeClientOptions) => ({ requestCode: () => onRequest(options) }));
  (window as unknown as { google: unknown }).google = {
    accounts: { id: { initialize: vi.fn(), prompt: vi.fn(), cancel: vi.fn() }, oauth2: { initCodeClient } },
  };
  return initCodeClient;
}

afterEach(() => {
  delete (window as unknown as { google?: unknown }).google;
});

describe('requestGoogleAuthorizationCode', () => {
  it('asks for a popup code with only the identity scopes, then resolves with the code', async () => {
    const init = installGis((options) => options.callback({ code: '4/abc' }));

    await expect(requestGoogleAuthorizationCode('web-client')).resolves.toBe('4/abc');

    const options = init.mock.calls[0][0];
    expect(options.client_id).toBe('web-client');
    expect(options.scope).toBe('openid email profile');
    expect(options.ux_mode).toBe('popup');
    expect(options.select_account).toBe(true);
  });

  it('treats a closed popup or a refusal as a cancel', async () => {
    installGis((options) => options.error_callback?.({ type: 'popup_closed' }));
    await expect(requestGoogleAuthorizationCode('web-client')).rejects.toThrow('Google sign-in was cancelled.');

    installGis((options) => options.callback({ error: 'access_denied' }));
    await expect(requestGoogleAuthorizationCode('web-client')).rejects.toThrow('Google sign-in was cancelled.');
  });

  it('explains a blocked popup', async () => {
    installGis((options) => options.error_callback?.({ type: 'popup_failed_to_open' }));
    await expect(requestGoogleAuthorizationCode('web-client')).rejects.toThrow('Allow pop-ups');
  });

  it('never resolves without a code', async () => {
    installGis((options) => options.callback({}));
    await expect(requestGoogleAuthorizationCode('web-client')).rejects.toThrow('authorization code');
  });

  it('refuses when Google sign-in is not configured', async () => {
    await expect(requestGoogleAuthorizationCode('')).rejects.toThrow('not configured');
  });
});
