import { useState } from 'react';
import { Loader, MonitorSmartphone } from 'lucide-react';
import { useToast } from '../common/Toast';
import { ModalDialog } from '../common/ModalDialog';
import { SessionsApi, SESSION_TRACKING_OFF } from '../../api/sessions';
import { errorCode, errorMessage, errorStatus } from '../../lib/api-errors';
import { notifyAccountChanged } from '../../lib/account-events';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

export const SIGN_OUT_OTHERS_COPY = {
  button: 'Sign out of all other devices',
  title: 'Sign out of all other devices?',
  message:
    'They stop using your account now and keep their message keys, so signing in on them again brings your messages back right away. Use Remove all other devices if one of them is lost or not yours.',
  confirm: 'Sign out',
  revoked: (n: number) => `Signed out of ${n} other device${n === 1 ? '' : 's'}.`,
  noneSignedIn: 'No other devices were signed in.',
  unavailable: 'Signing out other devices isn\u2019t available yet.',
  failed: 'Could not sign out your other devices.',
} as const;

/** The toast for a sign-out-others answer (exported for tests). */
export function signOutOthersResultMessage(revoked: number): string {
  return revoked > 0 ? SIGN_OUT_OTHERS_COPY.revoked(revoked) : SIGN_OUT_OTHERS_COPY.noneSignedIn;
}

/** The toast for a failed sign-out-others call: 409 SESSION_TRACKING_OFF, else the server's message. */
export function signOutOthersErrorMessage(err: unknown): string {
  if (errorStatus(err) === 409 && errorCode(err) === SESSION_TRACKING_OFF) return SIGN_OUT_OTHERS_COPY.unavailable;
  return errorMessage(err, SIGN_OUT_OTHERS_COPY.failed);
}

/**
 * "Sign out of all other devices", below the device list (DeviceManagementCard). Ends every other session
 * of the account on the server (`POST /chat/sessions/sign-out-others`); this browser stays signed in, and
 * the other devices keep their message keys (OneHookBackend docs/history-restore-plan.md 5.13). Separate
 * from Remove all other devices, which also deletes their keys.
 */
export function SignOutOthersCard() {
  const { showToast } = useToast();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const signOutOthers = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { devices } = await SessionsApi.signOutOthers();
      setConfirmOpen(false);
      showToast(signOutOthersResultMessage(devices), devices > 0 ? 'success' : 'info');
      if (devices > 0) notifyAccountChanged('devices');
    } catch (err) {
      setConfirmOpen(false);
      showToast(signOutOthersErrorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div className="flex items-start gap-3 min-w-0">
        <MonitorSmartphone className={`${ICON_SECTION.section.rowIcon} text-text-secondary mt-0.5 shrink-0`} />
        <div className="min-w-0">
          <div className="text-sm font-medium text-text">Other devices</div>
          <p className="text-xs text-text-secondary mt-0.5">
            Signed in somewhere you don&rsquo;t use right now? Sign out everywhere else and stay signed in here.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setConfirmOpen(true)}
        disabled={busy}
        {...trackProps(UiElement.SETTINGS_SIGN_OUT_OTHERS)}
        className="self-start sm:self-auto px-4 py-2 border border-border rounded-xl text-xs font-medium text-text hover:bg-surface-hover shrink-0 disabled:opacity-50"
      >
        {SIGN_OUT_OTHERS_COPY.button}
      </button>

      <ModalDialog
        open={confirmOpen}
        onClose={() => !busy && setConfirmOpen(false)}
        labelledBy="sign-out-others-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="sign-out-others-title" className="text-sm font-semibold text-text">
          {SIGN_OUT_OTHERS_COPY.title}
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{SIGN_OUT_OTHERS_COPY.message}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmOpen(false)}
            disabled={busy}
            {...trackProps(UiElement.SETTINGS_SIGN_OUT_OTHERS_CONFIRM, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void signOutOthers()}
            disabled={busy}
            aria-busy={busy}
            {...trackProps(UiElement.SETTINGS_SIGN_OUT_OTHERS_CONFIRM, { action: 'submit' })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-2"
          >
            {busy && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {SIGN_OUT_OTHERS_COPY.confirm}
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
