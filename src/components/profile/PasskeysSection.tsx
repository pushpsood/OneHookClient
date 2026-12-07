import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Fingerprint, KeyRound, Loader, Trash2 } from 'lucide-react';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { ChatEncryptionManager, normalizeCredentialId } from '../../lib/chat-encryption';
import {
  PASSKEY_COPY,
  backsRecovery,
  describePasskeyAddError,
  reconcilePasskeys,
  toPasskeyRows,
  type PasskeyRow,
} from '../../lib/passkey-management';
import { notifyAccountChanged, onAccountChanged } from '../../lib/account-events';
import { useGuardedAction } from '../../hooks/use-guarded-action';
import { useToast } from '../common/Toast';
import { ModalDialog } from '../common/ModalDialog';
import { LocalUnavailableButton } from '../common/LocalUnavailableButton';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { isLocalDevHost } from '../../lib/local-dev';
import { capturePasskeyUserHandle, rememberPasskeyCount } from '../../lib/remember-signed-in-account';

interface RecoveryInfo {
  prfWrapIds: string[];
  /** Recovery methods that don't depend on one device (PRF + escrow) on the active epoch. */
  independent: number;
}

function formatDate(date?: Date): string | undefined {
  return date?.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Account settings > Passkeys: the account's passkeys (Cognito ListWebAuthnCredentials), Add a passkey
 * (Cognito registration, then a PRF wrap so it can also restore messages) and Remove (Cognito
 * DeleteWebAuthnCredential, then the passkey's PRF wrap if it had one).
 */
export function PasskeysSection({ userId }: { userId?: string }) {
  const localDev = isLocalDevHost();
  const { showToast } = useToast();
  const { run, isBusy } = useGuardedAction();
  const manager = useMemo(() => (userId ? new ChatEncryptionManager(userId) : null), [userId]);

  const [rows, setRows] = useState<PasskeyRow[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<RecoveryInfo | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PasskeyRow | null>(null);
  const rowsRef = useRef<PasskeyRow[] | null>(null);
  rowsRef.current = rows;
  /** Ids present before the last add, so a lagging refetch can't drop the new passkey's placeholder. */
  const knownBeforeAdd = useRef<Set<string> | null>(null);
  const refreshSeq = useRef(0);

  /** Background refetch of the list and the recovery wraps. Never throws. */
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    const [list, methods] = await Promise.all([
      Promise.resolve()
        .then(() => getCognitoAuth().listPasskeys())
        .then((credentials) => ({ ok: true as const, rows: toPasskeyRows(credentials) }))
        .catch(() => ({ ok: false as const, rows: [] as PasskeyRow[] })),
      manager ? manager.historyUnlockMethods().catch(() => null) : Promise.resolve(null),
    ]);
    if (seq !== refreshSeq.current) return; // a newer refetch (or mutation) owns the state
    if (list.ok) {
      setRows((current) => reconcilePasskeys(current ?? [], list.rows, knownBeforeAdd.current));
      setListError(null);
    } else if (rowsRef.current === null) {
      setListError(PASSKEY_COPY.listFailed);
    }
    if (methods) {
      setRecovery({ prfWrapIds: methods.prfWrapIds ?? [], independent: methods.prf + methods.escrow });
    }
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

  const prfWrapIds = recovery?.prfWrapIds ?? [];

  const addPasskey = () =>
    run('add', async () => {
      let createdId: string | null = null;
      try {
        createdId = await getCognitoAuth().registerWebAuthn();
      } catch (err) {
        const failure = describePasskeyAddError(err);
        showToast(failure.message, failure.kind === 'cancelled' ? 'info' : 'error');
        return;
      }

      // Registered: show it now rather than after the refetch.
      refreshSeq.current += 1;
      knownBeforeAdd.current = new Set((rowsRef.current ?? []).filter((r) => !r.pending).map((r) => r.id));
      setRows((current) => [
        ...(current ?? []),
        { id: `pending-${Date.now()}`, name: PASSKEY_COPY.newPasskey, createdAt: new Date(), pending: true },
      ]);
      setListError(null);
      // The sign-in screen matches a chosen passkey to this account by its user handle; learn it now
      // if this browser does not know it yet. Background, best effort.
      if (userId) void capturePasskeyUserHandle(userId);

      // Also make it a way to restore message history: one more prompt stores the history key IN this
      // passkey (largeBlob) and gives it a PRF copy, so signing in with it restores history on any Apple
      // device. Best effort: a Google Password Manager passkey can't store data, and a browser that does
      // not hold the history key has nothing to store.
      let unlockId: string | null = null;
      if (manager && createdId) {
        try {
          const stored = await manager.storeKeyInPasskey(createdId);
          const methods = stored ? null : await manager.historyUnlockMethods();
          if (stored || methods?.prfWrapIds.some((id) => normalizeCredentialId(id) === normalizeCredentialId(createdId))) {
            unlockId = createdId;
          }
        } catch {
          /* sign-in still works with the passkey */
        }
      } else if (manager) {
        try {
          unlockId = await manager.addPasskeyUnlock(undefined);
        } catch {
          /* sign-in still works with the passkey */
        }
      }
      if (unlockId) {
        const id = unlockId;
        setRecovery((current) => ({
          prfWrapIds: [...(current?.prfWrapIds ?? []), id],
          independent: (current?.independent ?? 0) + 1,
        }));
      }
      showToast(unlockId ? PASSKEY_COPY.addedWithRecovery : PASSKEY_COPY.added, 'success');
      notifyAccountChanged('passkeys');
    });

  const removePasskey = (row: PasskeyRow) =>
    run(`remove:${row.id}`, async () => {
      setPendingRemove(null);
      const wasRecovery = backsRecovery(row.id, prfWrapIds);
      const snapshot = { rows: rowsRef.current, recovery };
      try {
        await getCognitoAuth().deletePasskey(row.id);
      } catch (err) {
        // Roll back anything a concurrent refetch changed while the delete was in flight.
        setRows(snapshot.rows);
        setRecovery(snapshot.recovery);
        showToast(err instanceof Error && err.message ? err.message : PASSKEY_COPY.removeFailed, 'error');
        return;
      }

      refreshSeq.current += 1;
      setRows((current) => (current ?? []).filter((r) => r.id !== row.id));
      if (wasRecovery) {
        const target = normalizeCredentialId(row.id);
        setRecovery((current) =>
          current
            ? {
                prfWrapIds: current.prfWrapIds.filter((id) => normalizeCredentialId(id) !== target),
                independent: Math.max(0, current.independent - 1),
              }
            : current
        );
      }

      let recoveryUpdated = true;
      if (wasRecovery && manager) {
        try {
          await manager.revokePasskeyUnlock(row.id);
        } catch {
          recoveryUpdated = false;
        }
      }
      showToast(recoveryUpdated ? PASSKEY_COPY.removed : PASSKEY_COPY.recoveryNotUpdated, recoveryUpdated ? 'success' : 'error');
      notifyAccountChanged(wasRecovery ? 'recovery' : 'passkeys');
    });

  const addBusy = isBusy('add');
  const removingRecovery = pendingRemove ? backsRecovery(pendingRemove.id, prfWrapIds) : false;
  const lastRecovery = removingRecovery && (recovery?.independent ?? 0) <= 1;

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
            const forRecovery = !row.pending && backsRecovery(row.id, prfWrapIds);
            const details = [row.kind, row.createdAt ? `Added ${formatDate(row.createdAt)}` : undefined]
              .filter(Boolean)
              .join(' · ');
            return (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 p-3 border border-border bg-surface"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-medium truncate">{row.name}</div>
                  {details && <div className="text-[11px] opacity-60">{details}</div>}
                  {forRecovery && (
                    <div className="text-[11px] text-green-600 inline-flex items-center gap-1">
                      <KeyRound className="w-3 h-3" aria-hidden="true" /> {PASSKEY_COPY.usedForRecovery}
                    </div>
                  )}
                </div>
                {!row.pending && (
                  // TODO(telemetry-parity): no backend id for removing a passkey yet (settings.passkey_remove)
                  <button
                    type="button"
                    onClick={() => setPendingRemove(row)}
                    disabled={removing}
                    aria-busy={removing}
                    aria-label={`Remove ${row.name}`}
                    data-track-exempt="disabled: pending telemetry id settings.passkey_remove, not yet in the backend catalog"
                    className="py-2 px-3 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:border-red-500 hover:text-red-500 disabled:opacity-50 inline-flex items-center gap-2 shrink-0"
                  >
                    {removing ? (
                      <Loader className={`${ICON_SECTION.section.actionIcon} animate-spin`} aria-hidden="true" />
                    ) : (
                      <Trash2 className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
                    )}
                    {removing ? 'Removing' : 'Remove'}
                  </button>
                )}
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
          onClick={() => void addPasskey()}
          disabled={addBusy}
          aria-busy={addBusy}
          {...trackProps(UiElement.SETTINGS_PASSKEY_ADD)}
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

      <ModalDialog
        open={Boolean(pendingRemove)}
        onClose={() => setPendingRemove(null)}
        labelledBy="remove-passkey-title"
        className="w-full max-w-sm rounded-2xl bg-surface-card border border-border p-6 space-y-4 shadow-2xl"
      >
        <h3 id="remove-passkey-title" className="text-sm font-semibold text-text">
          Remove {pendingRemove?.name ?? 'passkey'}?
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">
          You won&rsquo;t be able to sign in with this passkey any more. You can also delete it from your
          passkey manager.
        </p>
        {removingRecovery && (
          <p className="text-xs text-destructive leading-relaxed" role="alert">
            This passkey is used for message recovery. Removing it turns that recovery off, so a new
            device can&rsquo;t use it to restore your earlier messages.
            {lastRecovery &&
              ' It is your only recovery method: until you set up recovery again, only a device that can already read your messages can restore them.'}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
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
