import { useState } from 'react';
import { KeyRound } from 'lucide-react';
import { ChatEncryptionManager } from '../../lib/chat-encryption';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { useToast } from '../common/Toast';

/**
 * Shown once after signing in with a passkey that still holds the account's history key from before a
 * reset ("Start over"), on a device that holds the current key. Updating stores the current key in the
 * passkey (one Face ID / Touch ID), so it restores the new history on your other devices again.
 * "Not now" is remembered for that passkey and key, so it is never asked twice.
 */
const DISMISS_PREFIX = 'onehook.passkeyUpdate.dismissed';

export function passkeyUpdateDismissed(userId: string, credentialId: string, epoch: number): boolean {
  try {
    return localStorage.getItem(`${DISMISS_PREFIX}.${userId}.${credentialId}.${epoch}`) === '1';
  } catch {
    return false;
  }
}

export function PasskeyUpdatePrompt({
  userId,
  passkey,
}: {
  userId?: string;
  passkey: { credentialId: string; epoch: number } | null;
}) {
  const { showToast } = useToast();
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!userId || !passkey || closed || passkeyUpdateDismissed(userId, passkey.credentialId, passkey.epoch)) return null;

  const notNow = () => {
    try {
      localStorage.setItem(`${DISMISS_PREFIX}.${userId}.${passkey.credentialId}.${passkey.epoch}`, '1');
    } catch {
      /* private mode: just close */
    }
    setClosed(true);
  };

  const update = async () => {
    setBusy(true);
    try {
      // One targeted prompt; the server record follows the result (PASSKEY_BLOB or PASSKEY_SIGNIN_ONLY).
      const { result } = await new ChatEncryptionManager(userId).storeKeyInPasskey(passkey.credentialId);
      const stored = result === 'written';
      showToast(
        stored ? 'Passkey updated. It restores your messages on your other devices again.' : 'That passkey couldn’t be updated. You can try again later from Passkeys.',
        stored ? 'success' : 'error'
      );
      if (stored) setClosed(true);
    } catch {
      showToast('That passkey couldn’t be updated. You can try again later from Passkeys.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" role="dialog" aria-modal="true" aria-labelledby="passkey-update-title">
      <div className="max-w-md w-full border border-border p-6 bg-surface text-text space-y-4">
        <div className="flex items-start gap-3">
          <KeyRound className="w-5 h-5 mt-0.5 text-accent shrink-0" aria-hidden="true" />
          <div className="space-y-2">
            <h2 id="passkey-update-title" className="text-sm font-bold">Update this passkey</h2>
            <p className="text-xs opacity-70 leading-relaxed">
              You started over with new encryption keys, and the passkey you signed in with still has the old
              one. Update it so it restores your messages on your other devices. You&rsquo;ll be asked to
              confirm with your passkey once.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            onClick={() => void update()}
            disabled={busy}
            {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: 'update' })}
            className="py-3 px-6 bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            Update passkey
          </button>
          <button
            onClick={notNow}
            disabled={busy}
            {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { action: 'dismiss', value: 'update' })}
            className="py-3 px-6 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-accent transition-colors"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
