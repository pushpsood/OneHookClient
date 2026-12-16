import { useState } from 'react';
import { Loader, Trash2 } from 'lucide-react';
import { useToast } from '../common/Toast';
import { useGuardedAction } from '../../hooks/use-guarded-action';
import { errorMessage } from '../../lib/api-errors';
import { DELETE_CONFIRM_WORD, requestAccountDeletion, signOutDeletedAccount } from '../../lib/delete-account';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';

export const DELETE_ACCOUNT_COPY = {
  warning: '⚠ This will permanently delete your account, profile, photos, messages, and all data.',
  started: 'Profile deletion initiated. You will be signed out shortly.',
  failed: 'Could not delete profile.',
  noUser: 'No user ID found.',
  typeToConfirm: `Type ${DELETE_CONFIRM_WORD} to confirm.`,
} as const;

/** How long the "deletion initiated" toast shows before this browser signs out. */
export const SIGN_OUT_AFTER_DELETE_MS = 2000;

interface Props {
  /** The Cognito `sub`; resolved lazily in onboarding, where the profile may not be loaded yet. */
  userId: string | undefined | (() => Promise<string | undefined>);
  /** Phone, email and username at the time of the delete (they leave the saved-identifier list). */
  identifiers: () => readonly (string | null | undefined)[];
  /** The opening button's label. */
  label?: string;
  /** Where it is shown, for analytics (Settings by default). */
  context?: (typeof Screen)[keyof typeof Screen];
  /** After the sign-out; the default reloads the landing page so nothing of the account stays in memory. */
  onSignedOut?: () => void;
}

/**
 * The Delete account control with its "type DELETE" confirmation (lib/delete-account.ts). Shown in
 * Profile > Account settings and in the onboarding wizard.
 */
export function DeleteAccountSection({
  userId,
  identifiers,
  label = 'Delete Profile',
  context,
  onSignedOut = () => {
    window.location.href = '/';
  },
}: Props) {
  const { showToast } = useToast();
  const { run, isBusy } = useGuardedAction();
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const busy = isBusy('delete');
  const trackContext = context ? { context } : {};

  const confirmDelete = () =>
    run('delete', async () => {
      if (confirmText !== DELETE_CONFIRM_WORD) {
        showToast(DELETE_ACCOUNT_COPY.typeToConfirm, 'error');
        return;
      }
      const id = typeof userId === 'function' ? await userId() : userId;
      if (!id) {
        showToast(DELETE_ACCOUNT_COPY.noUser, 'error');
        return;
      }
      let session;
      try {
        session = await requestAccountDeletion({ userId: id, identifiers: identifiers() });
      } catch (err) {
        showToast(errorMessage(err, DELETE_ACCOUNT_COPY.failed), 'error');
        return;
      }
      showToast(DELETE_ACCOUNT_COPY.started, 'success');
      const deleted = session;
      // Sign out after a brief delay, so the member reads the toast.
      setTimeout(() => {
        void signOutDeletedAccount(deleted).finally(onSignedOut);
      }, SIGN_OUT_AFTER_DELETE_MS);
    });

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        {...trackProps(UiElement.SETTINGS_DELETE_ACCOUNT_OPEN, trackContext)}
        className="py-3 px-6 border-2 border-destructive/30 text-destructive hover:bg-destructive/10 transition-colors text-[10px] uppercase tracking-[0.2em] font-black inline-flex items-center gap-2"
      >
        <Trash2 className="w-4 h-4" />
        {label}
      </button>
    );
  }

  return (
    <div className="space-y-4 p-4 sm:p-6 border-2 border-destructive/30 bg-destructive/5">
      <p className="text-sm font-medium text-destructive">{DELETE_ACCOUNT_COPY.warning}</p>
      <p className="text-xs opacity-70">
        Type <span className="font-mono font-bold">{DELETE_CONFIRM_WORD}</span> to confirm:
      </p>
      <div className="flex flex-wrap gap-2 max-w-md">
        <input
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          placeholder={DELETE_CONFIRM_WORD}
          aria-label={`Type ${DELETE_CONFIRM_WORD} to confirm`}
          className="field-input flex-1 min-w-[8rem] font-mono"
          autoFocus
        />
        <button
          type="button"
          onClick={() => void confirmDelete()}
          disabled={busy || confirmText !== DELETE_CONFIRM_WORD}
          {...trackProps(UiElement.SETTINGS_DELETE_ACCOUNT_CONFIRM, trackContext)}
          className="py-2 px-4 bg-destructive text-white text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50 shrink-0"
        >
          {busy ? <Loader className="w-3 h-3 animate-spin" /> : 'Confirm Delete'}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setConfirmText('');
          }}
          disabled={busy}
          {...trackProps(UiElement.SETTINGS_DELETE_ACCOUNT_CONFIRM, { action: 'dismiss', ...trackContext })}
          className="py-2 px-4 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:bg-surface-hover text-text shrink-0 disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
