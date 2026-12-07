import { describe, expect, it, vi, beforeEach } from 'vitest';

const signalled: { handle: string | null | undefined; label: string | null | undefined }[] = [];
vi.mock('../lib/passkey-user-details', async (orig) => ({
  ...(await orig<typeof import('../lib/passkey-user-details')>()),
  signalPasskeyUserDetails: (handle: string | null | undefined, label: string | null | undefined) => {
    signalled.push({ handle, label });
  },
}));

import { currentPasskeyLabel } from '../lib/current-passkey-label';
import { passkeysFollowUsername } from '../lib/remember-signed-in-account';
import { REMEMBERED_ACCOUNTS_KEY } from '../lib/remembered-accounts';

/**
 * A passkey is saved under the member's CURRENT username. The ID token's preferred_username still has
 * the old one right after a change (8699335404 chose "pushp" and the passkey said the generated handle).
 */
const account = {
  username: 'a9a04cfb',
  sub: 'sub-1',
  phoneNumber: '+918699335404',
  name: 'brightfalcon9478',
  preferredUsername: 'brightfalcon9478',
};

describe('currentPasskeyLabel', () => {
  it("uses Identity's username, not the token's stale one", async () => {
    const label = await currentPasskeyLabel(account, async () => ({ username: 'pushp', phoneNumber: '+918699335404' }));
    expect(label).toBe('pushp · +91 ••••• •5404');
  });

  it('falls back to the token when Identity cannot be read', async () => {
    const label = await currentPasskeyLabel(account, async () => {
      throw new Error('offline');
    });
    expect(label).toBe('brightfalcon9478 · +91 ••••• •5404');
  });

  it('is null without a session', async () => {
    expect(await currentPasskeyLabel(null)).toBeNull();
  });
});

describe('passkeysFollowUsername', () => {
  beforeEach(() => {
    signalled.length = 0;
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    } });
    window.localStorage.setItem(REMEMBERED_ACCOUNTS_KEY, JSON.stringify([{
      username: 'a9a04cfb', sub: 'sub-1', displayName: 'brightfalcon9478', maskedPhone: '+91 ••••• •5404',
      hasPasskey: true, passkeyUserHandle: 'handle-1', lastUsedAt: 1,
    }]));
  });

  it('renames the saved passkeys to the new username at once', async () => {
    await passkeysFollowUsername('pushp', {
      getSignedInAccount: async () => account,
      listPasskeys: async () => [],
      getPasskeyUserHandle: async () => null,
    });
    expect(signalled).toEqual([{ handle: 'handle-1', label: 'pushp · +91 ••••• •5404' }]);
  });
});
