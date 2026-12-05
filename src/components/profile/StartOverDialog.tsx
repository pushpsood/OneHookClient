import { useEffect, useState } from 'react';
import { AlertTriangle, Loader } from 'lucide-react';
import { ModalDialog } from '../common/ModalDialog';
import { ChatEncryptionManager } from '../../lib/chat-encryption';
import { notifyAccountChanged } from '../../lib/account-events';
import { useGuardedAction } from '../../hooks/use-guarded-action';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';

/** What the member types to confirm. */
export const START_OVER_PHRASE = 'START OVER';

export const START_OVER_COPY = {
  title: 'Start over with new encryption keys?',
  what: 'OneHook makes new encryption keys for your messages. Your earlier messages can no longer be restored, on this browser or any other device, including new phones. This can’t be undone.',
  keeps:
    'New messages work as usual on all your devices. The people you’ve chatted with keep their own copies of your conversations.',
  tryFirst:
    'Try restoring first: use your passkey, or approve this browser from a phone or browser that can already read your messages.',
  done: 'You’ve started over. New messages use your new encryption keys.',
  lostRace:
    'Another of your devices changed your encryption keys just now, so nothing changed here. Reload, then restore from that device.',
  failed: 'Could not start over. Please try again.',
} as const;

/**
 * Destructive confirmation for the history reset (chat-encryption.ts `resetHistoryKey`). Opened from
 * account settings and from the chat devices card when this browser can't read earlier messages.
 */
export function StartOverDialog({
  userId,
  open,
  onClose,
  onDone,
}: {
  userId?: string;
  open: boolean;
  onClose: () => void;
  /** Called after this browser established the new epoch. */
  onDone?: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, isBusy } = useGuardedAction();
  const busy = isBusy('reset');

  useEffect(() => {
    if (!open) {
      setTyped('');
      setError(null);
      setNotice(null);
    }
  }, [open]);

  const confirmed = typed.trim().toUpperCase() === START_OVER_PHRASE;

  const confirm = () =>
    run('reset', async () => {
      if (!userId || !confirmed) return;
      setError(null);
      try {
        const established = await new ChatEncryptionManager(userId).resetHistoryKey();
        if (!established) {
          setError(START_OVER_COPY.lostRace);
          notifyAccountChanged('history-reset');
          return;
        }
        setNotice(START_OVER_COPY.done);
        notifyAccountChanged('history-reset');
        onDone?.();
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : START_OVER_COPY.failed);
      }
    });

  return (
    <ModalDialog
      open={open}
      onClose={() => !busy && onClose()}
      labelledBy="start-over-title"
      className="w-full max-w-md rounded-2xl bg-surface-card border border-border p-6 space-y-4 shadow-2xl text-text"
    >
      <h3 id="start-over-title" className="text-sm font-semibold flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-destructive" aria-hidden="true" />
        {START_OVER_COPY.title}
      </h3>
      {notice ? (
        <>
          <p className="text-xs text-green-600 leading-relaxed" role="status">
            {notice}
          </p>
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={onClose}
              {...trackProps(UiElement.CHAT_HISTORY_RECOVER_STEP, { value: 'done', context: Screen.SETTINGS })}
              className="px-4 py-2 border border-border rounded-lg text-xs font-medium hover:bg-surface-hover"
            >
              Done
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs leading-relaxed text-destructive">{START_OVER_COPY.what}</p>
          <p className="text-xs text-text-secondary leading-relaxed">{START_OVER_COPY.keeps}</p>
          <p className="text-xs text-text-secondary leading-relaxed">{START_OVER_COPY.tryFirst}</p>
          <label htmlFor="start-over-confirm" className="block text-xs">
            Type <span className="font-mono font-bold">{START_OVER_PHRASE}</span> to confirm
          </label>
          <input
            id="start-over-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={START_OVER_PHRASE}
            autoComplete="off"
            disabled={busy}
            className="field-input w-full font-mono"
          />
          {error && (
            <p className="text-xs text-red-600 leading-relaxed" role="alert">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              {...trackProps(UiElement.CHAT_HISTORY_RECOVER_STEP, { value: 'cancel', context: Screen.SETTINGS })}
              className="px-4 py-2 border border-border rounded-lg text-xs font-medium hover:bg-surface-hover disabled:opacity-50"
            >
              Cancel
            </button>
            {/* TODO(telemetry-parity): add "web" to chat.history_reset_confirm in the backend catalog and drop its parity/web.ts line */}
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={busy || !confirmed || !userId}
              aria-busy={busy}
              data-track-exempt="disabled: pending telemetry web parity enablement for chat.history_reset_confirm"
              className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-2"
            >
              {busy && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              Start over
            </button>
          </div>
        </>
      )}
    </ModalDialog>
  );
}
