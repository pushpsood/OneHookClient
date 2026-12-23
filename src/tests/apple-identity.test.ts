// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestAppleIdToken } from '../lib/apple-identity';

/** Sign in with Apple JS in popup mode: `AppleID.auth.init` then `AppleID.auth.signIn()`. */

type InitOptions = { clientId: string; scope: string; redirectURI: string; state?: string; usePopup: boolean };

function installAppleJs(signIn: (options: InitOptions) => Promise<unknown>) {
  let options: InitOptions | undefined;
  const init = vi.fn((o: InitOptions) => {
    options = o;
  });
  window.AppleID = { auth: { init, signIn: () => signIn(options!) as never } };
  return { init };
}

afterEach(() => {
  delete window.AppleID;
  document.getElementById('apple-sign-in-js')?.remove();
});

describe('requestAppleIdToken', () => {
  it('initialises Apple JS in popup mode with the Services ID and return URL, and returns token and code', async () => {
    const { init } = installAppleJs(async (o) => ({
      authorization: { id_token: 'apple.id.token', code: 'auth-code', state: o.state },
    }));

    await expect(requestAppleIdToken('club.onehook.web', 'https://onehook.club')).resolves.toEqual({
      idToken: 'apple.id.token',
      authorizationCode: 'auth-code',
    });
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        clientId: 'club.onehook.web',
        redirectURI: 'https://onehook.club',
        scope: 'name email',
        usePopup: true,
      })
    );
  });

  it('says it is not set up, without loading Apple JS, when there is no Services ID', async () => {
    await expect(requestAppleIdToken('', 'https://onehook.club')).rejects.toThrow(/not set up for this site/);
    expect(document.querySelector('script[src*="appleid.cdn-apple.com"]')).toBeNull();
  });

  it('rejects a missing state even when the token is present', async () => {
    installAppleJs(async () => ({ authorization: { id_token: 'id-token' } }));
    await expect(requestAppleIdToken('web', 'https://onehook.club')).rejects.toThrow('Apple sign-in failed');
  });

  it('removes failed scripts, prevents overlapping popups, and reloads on the next click', async () => {
    const first = requestAppleIdToken('web', 'https://onehook.club');
    await expect(requestAppleIdToken('web', 'https://onehook.club')).rejects.toThrow('Finish the open');
    const failed = document.getElementById('apple-sign-in-js')!;
    failed.dispatchEvent(new Event('error'));
    await expect(first).rejects.toThrow('Could not reach Apple');
    expect(failed.isConnected).toBe(false);
    const retry = requestAppleIdToken('web', 'https://onehook.club');
    installAppleJs(async ({ state }) => ({ authorization: { state, id_token: 'retry-token' } }));
    document.getElementById('apple-sign-in-js')!.dispatchEvent(new Event('load'));
    await expect(retry).resolves.toEqual({ idToken: 'retry-token' });
  });

  it('maps a closed popup to "cancelled"', async () => {
    installAppleJs(async () => {
      throw { error: 'popup_closed_by_user' };
    });
    await expect(requestAppleIdToken('club.onehook.web', 'https://onehook.club')).rejects.toThrow(
      'Apple sign-in was cancelled.'
    );
  });

  it('rejects a response without an identity token or with another state', async () => {
    installAppleJs(async () => ({ authorization: { code: 'auth-code' } }));
    await expect(requestAppleIdToken('club.onehook.web', 'https://onehook.club')).rejects.toThrow(
      'Apple did not return an identity token.'
    );

    installAppleJs(async () => ({ authorization: { id_token: 'apple.id.token', state: 'someone-else' } }));
    await expect(requestAppleIdToken('club.onehook.web', 'https://onehook.club')).rejects.toThrow(
      'Apple sign-in failed. Please try again.'
    );
  });
});
