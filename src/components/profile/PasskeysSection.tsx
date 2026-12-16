import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Fingerprint, KeyRound, Loader, Trash2 } from 'lucide-react';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { ChatEncryptionManager } from '../../lib/chat-encryption';
import { PASSKEY_COPY, reconcilePasskeys, toPasskeyRows, type PasskeyRow } from '../../lib/passkey-management';
import {
  RECOVERY_COPY,
  readPasskeyOverview,
  recoveryDepsFor,
  setUpRestorePasskey,
  storeInKnownPasskey,
  type PasskeyOverview,
  type PasskeySetupMode,
  type PasskeySetupResult,
} from '../../lib/account-recovery';
import {
  PASSKEY_ACTION_COPY,
  PASSKEY_STATUS_COPY,
  passkeyRowAction,
  passkeyStatus,
  type PasskeyRestoreStatus,
} from '../../lib/passkey-status';
import { forgetKnownPasskey, isKnownPasskey } from '../../lib/known-passkeys';
import { notifyAccountChanged, onAccountChanged } from '../../lib/account-events';
import { useGuardedAction } from '../../hooks/use-guarded-action';
import { useToast } from '../common/Toast';
import { ModalDialog } from '../common/ModalDialog';
import { LocalUnavailableButton } from '../common/LocalUnavailableButton';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { isLocalDevHost } from '../../lib/local-dev';
import { capturePasskeyUserHandle, rememberPasskeyCount } from '../../lib/remember-signed-in-account';
import { usePasskeyStorePrompt } from './PasskeyStorePrompt';
import { errorMessage } from '../../lib/api-errors';

function formatDate(date?: Date): string | undefined {
  return date?.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

const STATUS_TONE: Record<PasskeyRestoreStatus, string> = {
  restores: 'text-green-600',
  'needs-update': 'text-amber-600',
  'not-yet': 'text-amber-600',
  'signs-in-only': 'text-text-secondary',
};

/** What the member is told after an add / fix / save. */
function toastFor(result: PasskeySetupResult): { message: string; tone: 'success' | 'info' | 'error' } {
  switch (result.kind) {
    case 'protected':
      return { message: PASSKEY_COPY.addedWithRecovery, tone: 'success' };
    case 'signs-in-only':
      return { message: RECOVERY_COPY.signsInOnly, tone: 'info' };
    case 'not-stored':
      return { message: RECOVERY_COPY.notStored, tone: 'info' };
    case 'cancelled':
      return { message: PASSKEY_COPY.cancelled, tone: 'info' };
    case 'unsupported':
      return { message: RECOVERY_COPY.unsupported, tone: 'info' };
    default:
      return { message: result.message, tone: 'error' };
  }
}

/**
 * Account settings > Passkeys: the account's passkeys (Cognito ListWebAuthnCredentials), whether each
 * restores messages (OneHookBackend docs/history-restore-plan.md §4.1), Add a passkey (§5.3), Fix /
 * Update / Save, and Remove (Cognito DeleteWebAuthnCredential, then the passkey's status records).
 */
export function PasskeysSection({ userId }: { userId?: string }) {
  const localDev = isLocalDevHost();
  const { showToast } = useToast();
  const { run, isBusy } = useGuardedAction();
  const manager = useMemo(() => (userId ? new ChatEncryptionManager(userId) : null), [userId]);
  const storePrompt = usePasskeyStorePrompt();

  const [rows, setRows] = useState<PasskeyRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [overview, setOverview] = useState<PasskeyOverview | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PasskeyRow | null>(null);
  const rowsRef = useRef<PasskeyRow[] | null>(null);
  rowsRef.current = rows;
  /** Ids present before the last add, so a lagging refetch can't drop the new passkey's placeholder. */
  const knownBeforeAdd = useRef<Set<string> | null>(null);
  const refreshSeq = useRef(0);

  /** Background refetch of the list and the status records. Never throws. */
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    const list = await Promise.resolve()
      .then(() => getCognitoAuth().listPasskeys())
      .then((credentials) => ({ ok: true as const, rows: toPasskeyRows(credentials) }))
      .catch(() => ({ ok: false as const, rows: [] as PasskeyRow[] }));
    const status =
      manager && list.ok ? await readPasskeyOverview(manager, list.rows.map((r) => r.id)).catch(() => null) : null;
    if (seq !== refreshSeq.current) return; // a newer refetch (or mutation) owns the state
    if (list.ok) {
      setRows((current) => reconcilePasskeys(current ?? [], list.rows, knownBeforeAdd.current));
      setListError(null);
    } else if (rowsRef.current === null) {
      setListError(PASSKEY_COPY.listFailed);
    }
    if (status) setOverview(status);
  }, [manager]);

  useEffect(() => {
    void refresh();
    return onAccountChanged((change) => {
      if (change !== 'identity') void refresh();
    });
  }, [refresh]);

  // Keep this browser's remembered account (sign-in screen "Continue as") in step: it offers a
  // passkey only while the account has one. Pending placeholders count, removed rows do not.
  useEffect(() => {
    if (rows) rememberPasskeyCount(userId, rows.length);
  }, [rows, userId]);

  const statusOf = (id: string): PasskeyRestoreStatus =>
    passkeyStatus(id, overview?.records ?? [], overview?.activeEpoch);

  /** Shows a just-created passkey before the refetch returns it. */
  const showCreated = (credentialId: string) => {
    refreshSeq.current += 1;
    knownBeforeAdd.current = new Set((rowsRef.current ?? []).filter((r) => !r.pending).map((r) => r.id));
    setRows((current) => [
      ...(current ?? []),
      { id: credentialId, name: PASSKEY_COPY.newPasskey, createdAt: new Date(), pending: true },
    ]);
    setListError(null);
    // The sign-in screen matches a chosen passkey to this account by its user handle; learn it now
    // if this browser does not know it yet. Background, best effort.
    if (userId) void capturePasskeyUserHandle(userId);
  };

  const setUp = (mode: PasskeySetupMode, key: string) =>
    run(key, async () => {
      if (!userId) return;
      const deps = recoveryDepsFor(userId, storePrompt);
      const remember = deps.rememberPasskey;
      deps.rememberPasskey = (id) => {
        remember(id);
        showCreated(id);
      };
      const result = await setUpRestorePasskey(deps, mode);
      const { message, tone } = toastFor(result);
      showToast(message, tone);
      notifyAccountChanged(result.kind === 'protected' ? 'recovery' : 'passkeys');
      void refresh();
    });

  const fix = (row: PasskeyRow) =>
    run(`fix:${row.id}`, async () => {
      if (!userId) return;
      const result = await storeInKnownPasskey(userId, row.id);
      const { message, tone } =
        result.kind === 'protected'
          ? { message: PASSKEY_COPY.fixed, tone: 'success' as const }
          : result.kind === 'not-stored'
            ? { message: PASSKEY_COPY.notFixed, tone: 'info' as const }
            : toastFor(result);
      showToast(message, tone);
      notifyAccountChanged(result.kind === 'protected' ? 'recovery' : 'passkeys');
      void refresh();
    });

  const removePasskey = (row: PasskeyRow) =>
    run(`remove:${row.id}`, async () => {
      setPendingRemove(null);
      const hadRecords = statusOf(row.id) !== 'not-yet';
      const wasRestoring = statusOf(row.id) === 'restores';
      const snapshot = { rows: rowsRef.current, overview };
      try {
        await getCognitoAuth().deletePasskey(row.id);
      } catch (err) {
        // Roll back anything a concurrent refetch changed while the delete was in flight.
        setRows(snapshot.rows);
        setOverview(snapshot.overview);
        showToast(errorMessage(err, PASSKEY_COPY.removeFailed), 'error');
        return;
      }

      refreshSeq.current += 1;
      setRows((current) => (current ?? []).filter((r) => r.id !== row.id));
      forgetKnownPasskey(userId, row.id);

      let recordsUpdated = true;
      if (hadRecords && manager) {
        try {
          await manager.revokePasskeyRecords(row.id);
        } catch {
          recordsUpdated = false;
        }
      }
      showToast(recordsUpdated ? PASSKEY_COPY.removed : PASSKEY_COPY.recoveryNotUpdated, recordsUpdated ? 'success' : 'error');
      notifyAccountChanged(wasRestoring ? 'recovery' : 'passkeys');
      void refresh();
    });

  const addBusy = isBusy('add');
  const removingRestoring = pendingRemove ? statusOf(pendingRemove.id) === 'restores' : false;
  const restoringCount = (rows ?? []).filter((r) => !r.pending && statusOf(r.id) === 'restores').length;
  const lastRestoring = removingRestoring && restoringCount <= 1;
  const holdsActiveKey = overview?.holdsActiveKey ?? false;

  return (
    <div className="space-y-4" data-testid="passkeys-section">
      <div className="flex items-center gap-2">
        <Fingerprint className={`${ICON_SECTION.section.rowIcon} text-text-muted`} />
        <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-60">Passkeys</span>
      </div>
      <p className="text-xs opacity-50">Sign in with your face, fingerprint or device PIN.</p>

      {rows === null && !listError ? (
        <p className="text-xs opacity-50 flex items-center gap-2">
          <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> Loading passkeys…
        </p>
      ) : listError ? (
        <p className="text-xs text-red-600" role="alert">
          {listError}
        </p>
      ) : rows && rows.length === 0 ? (
        <p className="text-xs opacity-50">No passkeys on your account yet.</p>
      ) : (
        <ul className="space-y-2" aria-label="Your passkeys">
          {(rows ?? []).map((row) => {
            const removing = isBusy(`remove:${row.id}`);
            const fixing = isBusy(`fix:${row.id}`);
            const status = !row.pending && overview ? statusOf(row.id) : null;
            const action = status ? passkeyRowAction(status, isKnownPasskey(userId, row.id), holdsActiveKey) : null;
            const details = [row.kind, row.createdAt ? `Added ${formatDate(row.createdAt)}` : undefined]
              .filter(Boolean)
              .join(' · ');
            return (
              <li
                key={row.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 border border-border bg-surface"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-medium truncate">{row.name}</div>
                  {details && <div className="text-[11px] opacity-60">{details}</div>}
                  {status && (
                    <div className={`text-[11px] inline-flex items-center gap-1 ${STATUS_TONE[status]}`} data-testid="passkey-status">
                      <KeyRound className="w-3 h-3" aria-hidden="true" /> {PASSKEY_STATUS_COPY[status]}
                    </div>
                  )}
                  {status === 'signs-in-only' && (
                    <p className="text-[11px] text-text-secondary leading-relaxed">{PASSKEY_ACTION_COPY.signsInOnly}</p>
                  )}
                  {action === 'not-here' && (
                    <p className="text-[11px] text-text-secondary leading-relaxed">{PASSKEY_ACTION_COPY.notHere}</p>
                  )}
                  {action === 'save-restoring' && !localDev && (
                    <button
                      type="button"
                      onClick={() => void setUp('save-restoring', 'add')}
                      disabled={addBusy}
                      {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: 'save_restoring' })}
                      className="mt-1 text-[11px] font-semibold text-accent hover:underline disabled:opacity-50"
                    >
                      {PASSKEY_ACTION_COPY.saveRestoring}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {(action === 'fix' || action === 'update') && (
                    <button
                      type="button"
                      onClick={() => void fix(row)}
                      disabled={fixing}
                      aria-busy={fixing}
                      aria-label={`${action === 'fix' ? PASSKEY_ACTION_COPY.fix : PASSKEY_ACTION_COPY.update} ${row.name}`}
                      {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: action })}
                      className="py-2 px-3 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:border-accent hover:text-accent disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      {fixing && <Loader className={`${ICON_SECTION.section.actionIcon} animate-spin`} aria-hidden="true" />}
                      {action === 'fix' ? PASSKEY_ACTION_COPY.fix : PASSKEY_ACTION_COPY.update}
                    </button>
                  )}
                  {!row.pending && (
                    // TODO(telemetry-parity): no backend id for removing a passkey yet (settings.passkey_remove)
                    <button
                      type="button"
                      onClick={() => setPendingRemove(row)}
                      disabled={removing}
                      aria-busy={removing}
                      aria-label={`Remove ${row.name}`}
                      data-track-exempt="disabled: pending telemetry id settings.passkey_remove, not yet in the backend catalog"
                      className="py-2 px-3 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:border-red-500 hover:text-red-500 disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      {removing ? (
                        <Loader className={`${ICON_SECTION.section.actionIcon} animate-spin`} aria-hidden="true" />
                      ) : (
                        <Trash2 className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
                      )}
                      {removing ? 'Removing' : 'Remove'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {localDev ? (
        <LocalUnavailableButton
          feature="passkey"
          className="py-3 px-6 w-full bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black inline-flex justify-center items-center gap-2"
        >
          <Fingerprint className={ICON_SECTION.section.rowIcon} />
          Add a passkey
        </LocalUnavailableButton>
      ) : (
        <button
          type="button"
          onClick={() => void setUp('add', 'add')}
          disabled={addBusy}
          aria-busy={addBusy}
          {...trackProps(UiElement.SETTINGS_PASSKEY_ADD, { value: 'add' })}
          className="py-3 px-6 w-full sm:w-auto bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50 inline-flex justify-center items-center gap-2"
        >
          {addBusy ? (
            <Loader className={`${ICON_SECTION.section.rowIcon} animate-spin`} aria-hidden="true" />
          ) : (
            <Fingerprint className={ICON_SECTION.section.rowIcon} />
          )}
          {addBusy ? 'Adding passkey' : 'Add a passkey'}
        </button>
      )}

      {storePrompt.element}

      <ModalDialog
        open={Boolean(pendingRemove)}
        onClose={() => setPendingRemove(null)}
        labelledBy="remove-passkey-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="remove-passkey-title" className="text-sm font-semibold text-text">
          Remove {pendingRemove?.name ?? 'passkey'}?
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">
          You won&rsquo;t be able to sign in with this passkey any more. You can also delete it from your
          passkey manager.
        </p>
        {removingRestoring && (
          <p className="text-xs text-destructive leading-relaxed" role="alert">
            {PASSKEY_COPY.removeRestoring}
            {lastRestoring && ` ${PASSKEY_COPY.removeLastRestoring}`}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          {/* TODO(telemetry-parity): no backend id for the passkey removal dialog yet (settings.passkey_remove_confirm) */}
          <button
            type="button"
            onClick={() => setPendingRemove(null)}
            data-track-exempt="disabled: pending telemetry id settings.passkey_remove_confirm (dismiss), not yet in the backend catalog"
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => pendingRemove && void removePasskey(pendingRemove)}
            disabled={!pendingRemove || isBusy(`remove:${pendingRemove.id}`)}
            data-track-exempt="disabled: pending telemetry id settings.passkey_remove_confirm (submit), not yet in the backend catalog"
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            Remove passkey
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
