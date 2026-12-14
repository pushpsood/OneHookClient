import { useEffect, useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import { ChatEncryptionManager } from '../../lib/chat-encryption';
import { getCognitoAuth } from '../../lib/cognito-auth';
import {
  RECOVERY_COPY,
  readPasskeyOverview,
  recoveryDepsFor,
  setUpRestorePasskey,
} from '../../lib/account-recovery';
import { knownPasskeys } from '../../lib/known-passkeys';
import { notifyAccountChanged } from '../../lib/account-events';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { usePasskeyStorePrompt } from './PasskeyStorePrompt';

/**
 * Dismissible offer to add a passkey that restores messages (OneHookBackend
 * docs/history-restore-plan.md §5.2), repeating the sign-up offer in settings.
 *
 * Shown only when it helps: this browser holds the current history key (so it can store it) and no
 * passkey on the account restores messages yet. "Signs in only" passkeys don't count.
 */
const DISMISS_KEY = 'onehook.secondPasskeyNudge.dismissed';

export const PASSKEY_NUDGE_COPY = {
  title: 'Add a passkey',
  text: 'Add a passkey so you don’t lose your messages if this browser’s data is cleared. Signing in with it on another device restores them too.',
  done: 'Your passkey restores your messages now.',
} as const;

export function SecondPasskeyNudge({ userId }: { userId?: string }) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const storePrompt = usePasskeyStorePrompt();

  useEffect(() => {
    if (!userId) return;
    if (localStorage.getItem(`${DISMISS_KEY}.${userId}`) === '1') return;

    let active = true;
    void (async () => {
      try {
        const ids = (await getCognitoAuth().listPasskeys())
          .map((c) => c.credentialId)
          .filter((id): id is string => Boolean(id));
        const overview = await readPasskeyOverview(new ChatEncryptionManager(userId), ids, knownPasskeys(userId));
        if (!active) return;
        setVisible(Boolean(overview.activeEpoch) && overview.holdsActiveKey && !overview.checklist.passkeyDone);
      } catch {
        /* never block the page on a nudge */
      }
    })();
    return () => {
      active = false;
    };
  }, [userId]);

  if (!userId || (!visible && !message)) return storePrompt.element;

  const dismiss = () => {
    localStorage.setItem(`${DISMISS_KEY}.${userId}`, '1');
    setVisible(false);
    setMessage(undefined);
  };

  const addPasskey = async () => {
    setBusy(true);
    setMessage(undefined);
    try {
      const result = await setUpRestorePasskey(recoveryDepsFor(userId, storePrompt), 'recovery');
      if (result.kind === 'protected') {
        setMessage(PASSKEY_NUDGE_COPY.done);
        setVisible(false);
        notifyAccountChanged('recovery');
      } else if (result.kind === 'signs-in-only') {
        setMessage(RECOVERY_COPY.signsInOnly);
      } else if (result.kind === 'not-stored') {
        setMessage(RECOVERY_COPY.notStored);
      } else if (result.kind === 'unsupported') {
        setMessage(RECOVERY_COPY.unsupported);
      } else if (result.kind === 'error') {
        setMessage(result.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-border p-4 sm:p-6 bg-surface text-text space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <KeyRound className={`${ICON_SECTION.section.headingIcon} mt-0.5 text-accent shrink-0`} aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <span className="text-[10px] uppercase tracking-[0.3em] font-black text-accent block">
              {PASSKEY_NUDGE_COPY.title}
            </span>
            <p className="text-xs opacity-60 leading-relaxed">{PASSKEY_NUDGE_COPY.text}</p>
          </div>
        </div>
        <button
          onClick={dismiss}
          aria-label="Dismiss"
          {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { action: 'dismiss' })}
          className={`${ICON_SECTION.modalHeader.button} shrink-0`}
        >
          <X className={ICON_SECTION.modalHeader.icon} />
        </button>
      </div>

      {message && <p className="text-xs opacity-70 leading-relaxed">{message}</p>}

      {visible && (
        <div className="flex flex-wrap gap-3">
          <button
            onClick={() => void addPasskey()}
            disabled={busy}
            {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: 'add' })}
            className="py-3 px-6 bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            Add a passkey
          </button>
          <button
            onClick={dismiss}
            {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { action: 'dismiss' })}
            className="py-3 px-6 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-accent transition-colors"
          >
            Not now
          </button>
        </div>
      )}
      {storePrompt.element}
    </div>
  );
}
