import { useEffect, useState } from 'react';
import { CheckCircle2, Circle, Info, KeyRound, Loader, X } from 'lucide-react';
import { DeviceManagementCard } from './DeviceManagementCard';
import { RECOVERY_COPY, readRecoveryChecklist, recoveryDepsFor, setUpRestorePasskey } from '../../lib/account-recovery';
import { RECOVERY_CHECKLIST_COPY, type RecoveryChecklist } from '../../lib/passkey-status';
import { usePasskeyStorePrompt } from './PasskeyStorePrompt';
import { Screen, UiElement, trackProps, trackUi } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { isLocalDevHost } from '../../lib/local-dev';
import { notifyAccountChanged } from '../../lib/account-events';
import { useGuardedAction } from '../../hooks/use-guarded-action';
import { LocalUnavailableButton } from '../common/LocalUnavailableButton';

/**
 * Profile > Account recovery: the recovery checklist (OneHookBackend docs/history-restore-plan.md
 * §4.2), the action for the open checkpoint, and below that the same devices / restore panel Settings
 * has (DeviceManagementCard). Closing it is `profile.recovery_open` dismiss.
 *
 * On the web the iCloud Keychain checkpoint is information only ("Set up on your iPhone"); recovery is
 * finished once a passkey restores messages for the current key. "Signs in only" passkeys never count.
 */
export function AccountRecoveryDialog({
  userId,
  open,
  checklist,
  onClose,
  onChecklistChange,
}: {
  userId?: string;
  open: boolean;
  /** Last known checklist, or null when unknown. */
  checklist: RecoveryChecklist | null;
  onClose: () => void;
  onChecklistChange: (checklist: RecoveryChecklist) => void;
}) {
  const { run, isBusy } = useGuardedAction();
  const busy = isBusy('setup');
  const [message, setMessage] = useState<string | null>(null);
  const storePrompt = usePasskeyStorePrompt();

  useEffect(() => {
    if (!open) {
      setMessage(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  // Guarded: a second click while the passkey sheet is up must not start a second registration.
  const setUp = () =>
    run('setup', async () => {
      if (!userId) return;
      setMessage(null);
      const result = await setUpRestorePasskey(recoveryDepsFor(userId, storePrompt), 'recovery');
      if (result.kind === 'protected') {
        // Shown at once; the other recovery views refetch in the background.
        onChecklistChange({ passkeyDone: true, onlySignInPasskeys: false, finished: true, passkeyAction: null });
        notifyAccountChanged('recovery');
        return;
      }
      if (result.kind === 'cancelled') {
        trackUi(UiElement.SETTINGS_RECOVERY_SETUP, { action: 'dismiss', context: Screen.PROFILE });
        setMessage(RECOVERY_COPY.cancelled);
      } else if (result.kind === 'unsupported') {
        setMessage(RECOVERY_COPY.unsupported);
      } else if (result.kind === 'signs-in-only') {
        setMessage(RECOVERY_COPY.signsInOnly);
      } else if (result.kind === 'not-stored') {
        setMessage(RECOVERY_COPY.notStored);
      } else {
        setMessage(result.message);
      }
      notifyAccountChanged('passkeys');
      const latest = await readRecoveryChecklist(userId);
      if (latest) onChecklistChange(latest);
    });

  const finished = checklist?.finished === true;
  const actionLabel =
    checklist?.passkeyAction === 'fix'
      ? RECOVERY_CHECKLIST_COPY.fix
      : checklist?.passkeyAction === 'update'
        ? RECOVERY_CHECKLIST_COPY.update
        : RECOVERY_CHECKLIST_COPY.passkeyMissing;

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
      data-track-exempt="backdrop: click-away that closes account recovery; the Close control (profile.recovery_open dismiss) is tracked."
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-recovery-title"
        className="max-w-2xl w-full max-h-[90dvh] overflow-y-auto bg-surface-card text-text border border-border shadow-2xl rounded-2xl"
        onClick={(e) => e.stopPropagation()}
        data-track-exempt="backdrop: modal container; stops backdrop dismissal, not an interactive control."
      >
        <div className="flex items-start justify-between gap-4 p-4 sm:p-6 border-b border-border">
          <div className="space-y-1 min-w-0">
            <h2 id="account-recovery-title" className="text-lg font-bold">
              Account recovery
            </h2>
            <p className="text-xs text-text-secondary leading-relaxed max-w-md">
              With recovery set up, your earlier messages can be restored when you sign in on another
              device or a new phone. You can sign in and chat on any device either way.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            {...trackProps(UiElement.PROFILE_RECOVERY_OPEN, { action: 'dismiss' })}
            className={`${ICON_SECTION.modalHeader.button} shrink-0`}
          >
            <X className={ICON_SECTION.modalHeader.icon} />
          </button>
        </div>

        <div className="p-4 sm:p-6 space-y-6">
          <p
            className={`text-sm flex items-center gap-2 ${finished ? 'text-green-600' : ''}`}
            role="status"
            data-testid="recovery-status"
          >
            {finished ? (
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <KeyRound className="w-4 h-4 text-accent" aria-hidden="true" />
            )}
            {checklist ? (finished ? RECOVERY_CHECKLIST_COPY.finished : RECOVERY_CHECKLIST_COPY.notFinished) : 'Set up recovery with a passkey.'}
          </p>

          <ul className="space-y-3" aria-label="Recovery checklist">
            <li className="flex items-start gap-3" data-testid="checkpoint-passkey">
              {checklist?.passkeyDone ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 text-green-600 shrink-0" aria-label="Done" />
              ) : (
                <Circle className="w-4 h-4 mt-0.5 text-text-muted shrink-0" aria-label="Not done" />
              )}
              <div className="space-y-2 min-w-0">
                <p className="text-sm font-medium">{RECOVERY_CHECKLIST_COPY.passkeyStep}</p>
                {checklist?.onlySignInPasskeys && (
                  <p className="text-xs text-text-secondary leading-relaxed">{RECOVERY_CHECKLIST_COPY.onlySignIn}</p>
                )}
                {!checklist?.passkeyDone &&
                  // Creating a passkey can't happen on localhost.
                  (isLocalDevHost() ? (
                    <LocalUnavailableButton
                      feature="passkey"
                      className="py-2.5 px-4 bg-accent text-bg text-xs font-semibold rounded-xl inline-flex items-center gap-2"
                    >
                      {actionLabel}
                    </LocalUnavailableButton>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void setUp()}
                      disabled={busy || !userId}
                      aria-busy={busy}
                      {...trackProps(UiElement.SETTINGS_RECOVERY_SETUP, { context: Screen.PROFILE })}
                      className="py-2.5 px-4 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity disabled:opacity-40 inline-flex items-center gap-2 cursor-pointer"
                    >
                      {busy && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      {actionLabel}
                    </button>
                  ))}
                {message && (
                  <p className="text-xs text-text-secondary leading-relaxed" role="alert">
                    {message}
                  </p>
                )}
              </div>
            </li>
            <li className="flex items-start gap-3" data-testid="checkpoint-icloud">
              <Info className="w-4 h-4 mt-0.5 text-text-muted shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-sm font-medium">{RECOVERY_CHECKLIST_COPY.icloudStep}</p>
                <p className="text-xs text-text-secondary">{RECOVERY_CHECKLIST_COPY.icloudInfo}</p>
              </div>
            </li>
          </ul>

          {storePrompt.element}

          <DeviceManagementCard />
        </div>
      </div>
    </div>
  );
}
