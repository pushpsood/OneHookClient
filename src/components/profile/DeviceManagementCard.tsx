import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader, LogOut, MonitorSmartphone, ShieldCheck, History, Trash2, RotateCcw } from 'lucide-react';
import { ChatEncryptionManager, type DeviceOverview } from '../../lib/chat-encryption';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../common/Toast';
import { HistoryRecoveryModal } from '../chat/HistoryRecoveryModal';
import { SecondPasskeyNudge } from './SecondPasskeyNudge';
import { ModalDialog } from '../common/ModalDialog';
import { StartOverDialog } from './StartOverDialog';
import { notifyAccountChanged, onAccountChanged, requestAccountRecoveryOpen } from '../../lib/account-events';
import { DevicesApi, ONLY_HISTORY_HOLDERS, OWN_DEVICE } from '../../api/devices';
import { SignOutOthersCard } from './SignOutOthersCard';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { errorCode, errorMessage, errorStatus } from '../../lib/api-errors';

/** Remove (one device): OneHookBackend docs/history-restore-plan.md 5.13, "What the member sees". */
export const REMOVE_DEVICE_COPY = {
  title: (device: string) => `Remove ${device}?`,
  message:
    'It is signed out and its message keys are deleted from it. To read messages there again, sign in and restore them with your passkey or a QR code. It can’t read anything new unless you sign in again.',
  confirm: 'Remove',
  removed: (device: string) => `${device} is removed.`,
  removeAndStartOver: 'Remove and start over',
} as const;

/** Sign out (one device): it keeps its keys and stays on the list. */
export const SIGN_OUT_DEVICE_COPY = {
  button: 'Sign out',
  title: (device: string) => `Sign out ${device}?`,
  message:
    'It stops using your account now. Its message keys stay on it, so if you sign in there again your messages come back right away. Use Remove if you no longer trust this device.',
  confirm: 'Sign out',
  signedOut: (device: string) => `${device} is signed out.`,
  ownDevice: 'Use Sign out in Settings to sign out this browser.',
  gone: 'That device is no longer on your account.',
  failed: 'Could not sign out the device.',
} as const;

/** Remove all other devices, and the warning when they are the only places the history is kept. */
export const REMOVE_OTHERS_COPY = {
  button: 'Remove all other devices',
  title: 'Remove all other devices?',
  message:
    'They are signed out and their message keys are deleted. To use one again, sign in and restore your messages with your passkey or a QR code.',
  confirm: 'Remove',
  removed: (n: number) => `Removed ${n} other device${n === 1 ? '' : 's'}.`,
  failed: 'Could not remove your other devices.',
  warningTitle: 'Your message history',
  warning:
    'Your other devices are the only places your message history is kept. Set up account recovery first, or remove them anyway and lose your old messages.',
  setUpRecovery: 'Set up recovery',
  removeAnyway: 'Remove anyway',
} as const;

/** The toast for a failed Sign out (exported for tests). */
export function signOutDeviceErrorMessage(err: unknown): string {
  if (errorStatus(err) === 409 && errorCode(err) === OWN_DEVICE) return SIGN_OUT_DEVICE_COPY.ownDevice;
  if (errorStatus(err) === 404) return SIGN_OUT_DEVICE_COPY.gone;
  return errorMessage(err, SIGN_OUT_DEVICE_COPY.failed);
}

const deviceLabel = (device: { displayName?: string; platform: string }) =>
  device.displayName || `${device.platform} device`;

/**
 * Shows the devices registered for end-to-end encrypted chat (wire v2), the account-history key
 * status, and the four device actions (OneHookBackend docs/history-restore-plan.md §5.13):
 *  - per other device, **Sign out** (ends only its sign-in; it keeps its keys and stays on the list) and
 *    **Remove** (signs it out, deletes its entry, push tokens and history-key copies; it deletes its keys
 *    and can't register again with the same id; Start over is offered for a lost device);
 *  - below the list, **Sign out of all other devices** (SignOutOthersCard) and **Remove all other
 *    devices** (with the ONLY_HISTORY_HOLDERS warning when the others are the only places the message
 *    history is kept).
 * Each action is confirmed first and reports its result. This browser itself uses the normal sign-out.
 */
export function DeviceManagementCard() {
  const { showToast } = useToast();
  const { currentUser } = useAppStore();
  const userId = currentUser?.id;

  const manager = useMemo(
    () => (userId ? new ChatEncryptionManager(userId) : null),
    [userId]
  );

  const [overview, setOverview] = useState<DeviceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<{ deviceId: string; label: string } | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState<{ deviceId: string; label: string } | null>(null);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const [confirmRemoveOthers, setConfirmRemoveOthers] = useState(false);
  const [historyWarning, setHistoryWarning] = useState(false);
  const [removingOthers, setRemovingOthers] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [startOverOpen, setStartOverOpen] = useState(false);

  const load = useCallback(async () => {
    if (!manager) return;
    try {
      setLoading(true);
      setError(null);
      // Ensure this device is registered before reading the registry, so a brand-new device shows
      // up in its own list.
      await manager.initialize().catch(() => {
        /* registration is best-effort; still show whatever the registry returns */
      });
      const data = await manager.getDeviceOverview();
      setOverview(data);
    } catch (err) {
      setError(errorMessage(err, 'Could not load your devices.'));
    } finally {
      setLoading(false);
    }
  }, [manager]);

  useEffect(() => {
    void load();
    // A reset or recovery change elsewhere in settings changes this browser's status.
    return onAccountChanged((change) => {
      // 'devices': another device was removed (a live DEVICE_REMOVED notification).
      if (change === 'history-reset' || change === 'recovery' || change === 'devices') void load();
    });
  }, [load]);

  const handleRevoke = useCallback(
    async (deviceId: string, label: string, options: { startOver: boolean }) => {
      if (!manager) return;
      try {
        setRevoking(deviceId);
        await manager.revokeDevice(deviceId);
      } catch (err) {
        showToast(errorMessage(err, 'Could not remove the device.'), 'error');
        setRevoking(null);
        return;
      }
      setRevoking(null);
      showToast(REMOVE_DEVICE_COPY.removed(label), 'success');
      if (options.startOver) setStartOverOpen(true);
      await load();
    },
    [manager, showToast, load]
  );

  const handleSignOut = useCallback(
    async (deviceId: string, label: string) => {
      try {
        setSigningOut(deviceId);
        await DevicesApi.signOutDevice(deviceId);
        showToast(SIGN_OUT_DEVICE_COPY.signedOut(label), 'success');
      } catch (err) {
        showToast(signOutDeviceErrorMessage(err), 'error');
      } finally {
        setSigningOut(null);
      }
      await load();
    },
    [showToast, load]
  );

  const otherDevices = useMemo(
    () => (overview?.devices ?? []).filter((d) => !d.isCurrentDevice && !d.revoked),
    [overview]
  );

  const handleRemoveOthers = useCallback(
    async (acknowledgeHistoryLoss: boolean) => {
      const deviceId = overview?.currentDeviceId ?? overview?.devices.find((d) => d.isCurrentDevice)?.deviceId;
      if (!deviceId) {
        showToast(REMOVE_OTHERS_COPY.failed, 'error');
        return;
      }
      setRemovingOthers(true);
      try {
        const { removed } = await DevicesApi.removeOtherDevices({
          deviceId,
          holdsHistoryKey: overview?.historyStatus === 'holding',
          acknowledgeHistoryLoss,
        });
        setHistoryWarning(false);
        showToast(REMOVE_OTHERS_COPY.removed(removed), 'success');
        notifyAccountChanged('devices');
      } catch (err) {
        if (errorStatus(err) === 409 && errorCode(err) === ONLY_HISTORY_HOLDERS) {
          setHistoryWarning(true);
          return;
        }
        setHistoryWarning(false);
        showToast(errorMessage(err, REMOVE_OTHERS_COPY.failed), 'error');
      } finally {
        setRemovingOthers(false);
      }
      await load();
    },
    [overview, showToast, load]
  );

  const historyLabel = useMemo(() => {
    // Two states only. The old copy for a "future-only" device said older messages "stay on the original
    // device", which asserted a permanent limitation — and is now simply wrong: such a device can
    // usually unlock with one biometric prompt via a synced passkey, or with a tap of approval from a
    // device that already has the key. Telling the user it is impossible would cost them their history
    // for no reason.
    // Until the registry answers nothing is known: saying "new messages only" here flashed the wrong status
    // on a browser that holds the key, and showed the status without its restore action.
    if (overview == null) {
      return { title: 'Checking this browser…', text: '', tone: 'text-text-secondary' };
    }
    if (overview.historyStatus === 'holding') {
      return {
        title: 'This browser can read all your messages',
        text: 'It can open your earlier messages too, and can give your other devices access to them.',
        tone: 'text-green-600',
      };
    }
    return {
      title: 'This browser can read new messages only, for now',
      text: 'Messages that arrive from now on open here as usual. Messages sent before this browser was added are locked with a key it doesn’t have yet. That’s normal on a browser you’ve just signed in on. To read them here, restore with your passkey, or approve this device from a phone or browser that can already read them.',
      tone: 'text-amber-600',
    };
  }, [overview]);

  // Anything other than "holding" benefits from the unlock ladder, so the action is offered whenever
  // this device cannot read history. The modal itself gates every sub-case (already holding, nothing to
  // restore from), so offering it here can never promise something that would do nothing.
  const canRestoreHistory = overview != null && overview.historyStatus !== 'holding';

  return (
    <div className="border border-border p-5 sm:p-8 space-y-8 bg-surface-card text-text">
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <MonitorSmartphone className={`${ICON_SECTION.section.headingIcon} text-accent shrink-0`} />
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-[0.3em] font-black text-accent">
            Chat Devices
          </div>
          <p className="mt-1 text-xs opacity-50 leading-relaxed">
            Devices that can read your end-to-end encrypted chats. Revoke any you no longer use.
          </p>
        </div>
      </div>

      {/* History key status */}
      <div className="flex items-start gap-3 pt-4 border-t border-border min-w-0">
        <History className={`${ICON_SECTION.section.rowIcon} mt-0.5 text-text-muted shrink-0`} />
        <div className="space-y-2 min-w-0">
          <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-60 block">
            History Recovery Key
          </span>
          <p className={`text-xs font-semibold ${historyLabel.tone}`} data-testid="history-status-title">
            {historyLabel.title}
          </p>
          {historyLabel.text && <p className="text-xs leading-relaxed text-text-secondary">{historyLabel.text}</p>}
          {canRestoreHistory && (
            // Second entry point into the same flow the chat prompt opens. Users who notice missing
            // history often come looking here first, and a transfer started from settings behaves
            // identically — it is an account-level key, not a per-conversation one. Shown for both
            // Shown for any device that cannot yet read history, so there is always a reachable way to
            // start the unlock ladder — the in-chat prompt only appears once a conversation with
            // unreadable history actually loads.
            <button
              onClick={() => setRecoveryOpen(true)}
              {...trackProps(UiElement.SETTINGS_RECOVERY_SETUP)}
              className="mt-1 py-2 px-4 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-accent hover:text-accent transition-colors inline-flex items-center gap-2"
            >
              <History className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
              Restore earlier messages
            </button>
          )}
          {canRestoreHistory && (
            <>
              <p className="text-xs leading-relaxed text-text-secondary">
                No passkey and no other device that can read them? You can start over with new
                encryption keys instead. Earlier messages then can&rsquo;t be restored anywhere.
              </p>
              <button
                type="button"
                onClick={() => setStartOverOpen(true)}
                {...trackProps(UiElement.CHAT_HISTORY_RECOVER_STEP, { value: 'reset_open', context: Screen.SETTINGS })}
                className="py-2 px-4 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-red-500 hover:text-red-500 transition-colors inline-flex items-center gap-2"
              >
                <RotateCcw className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
                Start over
              </button>
            </>
          )}
        </div>
      </div>

      {/* Redundancy nudge: shown only when this device can actually seal another wrap. */}
      <SecondPasskeyNudge userId={userId} />

      {/* Device list */}
      <div className="space-y-4 pt-4 border-t border-border">
        <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-60 block">
          Active Devices
        </span>

        {loading ? (
          <div className="flex items-center gap-2 text-xs opacity-50">
            <Loader className="w-4 h-4 animate-spin" /> Loading devices…
          </div>
        ) : error ? (
          <p className="text-xs text-red-600">{error}</p>
        ) : !overview?.devices.length ? (
          <p className="text-xs opacity-50">No devices registered yet.</p>
        ) : (
          <ul className="space-y-3">
            {overview.devices.map((device) => (
              <li
                key={device.deviceId}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 p-3.5 sm:p-4 border border-border bg-surface"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium truncate">
                      {device.displayName || `${device.platform} device`}
                    </span>
                    {device.isCurrentDevice && (
                      <span className="inline-flex items-center gap-1 text-[9px] uppercase tracking-[0.2em] font-black text-green-600">
                        <ShieldCheck className="w-3 h-3" /> This device
                      </span>
                    )}
                    {device.revoked && (
                      <span className="text-[9px] uppercase tracking-[0.2em] font-black text-red-500">
                        Revoked
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono opacity-40 truncate">
                    {device.platform} · v{device.maxEnvelopeVersion} · {device.deviceId.slice(0, 8)}
                  </div>
                </div>
                {!device.isCurrentDevice && !device.revoked && (
                  <div className="self-start sm:self-auto flex flex-wrap gap-2 shrink-0">
                    <button
                      onClick={() => setConfirmSignOut({ deviceId: device.deviceId, label: deviceLabel(device) })}
                      disabled={signingOut === device.deviceId || revoking === device.deviceId}
                      {...trackProps(UiElement.SETTINGS_DEVICE_SIGN_OUT)}
                      className="py-2 px-4 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-accent hover:text-accent transition-colors disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      {signingOut === device.deviceId ? (
                        <Loader className={`${ICON_SECTION.section.actionIcon} animate-spin`} />
                      ) : (
                        <LogOut className={ICON_SECTION.section.actionIcon} />
                      )}
                      {SIGN_OUT_DEVICE_COPY.button}
                    </button>
                    <button
                      onClick={() => setConfirmRevoke({ deviceId: device.deviceId, label: deviceLabel(device) })}
                      disabled={revoking === device.deviceId || signingOut === device.deviceId}
                      {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE)}
                      className="py-2 px-4 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-red-500 hover:text-red-500 transition-colors disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      {revoking === device.deviceId ? (
                        <Loader className={`${ICON_SECTION.section.actionIcon} animate-spin`} />
                      ) : (
                        <Trash2 className={ICON_SECTION.section.actionIcon} />
                      )}
                      Remove
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Below the list: the "all other devices" actions. */}
      <div className="space-y-4 pt-4 border-t border-border">
        <SignOutOthersCard />
        {otherDevices.length > 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <Trash2 className={`${ICON_SECTION.section.rowIcon} text-text-secondary mt-0.5 shrink-0`} />
              <div className="min-w-0">
                <div className="text-sm font-medium text-text">{REMOVE_OTHERS_COPY.button}</div>
                <p className="text-xs text-text-secondary mt-0.5">
                  Lost a device, or one isn&rsquo;t yours? Remove every other device and delete its message keys.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setConfirmRemoveOthers(true)}
              disabled={removingOthers}
              {...trackProps(UiElement.SETTINGS_REMOVE_OTHERS)}
              className="self-start sm:self-auto px-4 py-2 border border-border rounded-xl text-xs font-medium text-red-600 hover:bg-surface-hover shrink-0 disabled:opacity-50"
            >
              {REMOVE_OTHERS_COPY.button}
            </button>
          </div>
        )}
      </div>

      <HistoryRecoveryModal
        userId={userId}
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        // Re-read the registry so the status flips to "holding" straight away.
        onRecovered={() => void load()}
      />

      <StartOverDialog
        userId={userId}
        open={startOverOpen}
        onClose={() => setStartOverOpen(false)}
        onDone={() => void load()}
      />

      <ModalDialog
        open={Boolean(confirmRevoke)}
        onClose={() => setConfirmRevoke(null)}
        labelledBy="revoke-device-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="revoke-device-title" className="text-sm font-semibold text-text">
          {REMOVE_DEVICE_COPY.title(confirmRevoke?.label ?? 'this device')}
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{REMOVE_DEVICE_COPY.message}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmRevoke(null)}
            {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover"
          >
            Cancel
          </button>
          {/* For a lost or stolen device. */}
          <button
            type="button"
            disabled={!confirmRevoke || revoking === confirmRevoke.deviceId}
            onClick={async () => {
              if (!confirmRevoke) return;
              const { deviceId: id, label } = confirmRevoke;
              setConfirmRevoke(null);
              await handleRevoke(id, label, { startOver: true });
            }}
            {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { value: 'remove_start_over' })}
            className="px-4 py-2 border border-red-600 text-red-600 rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {REMOVE_DEVICE_COPY.removeAndStartOver}
          </button>
          <button
            type="button"
            disabled={!confirmRevoke || revoking === confirmRevoke.deviceId}
            onClick={async () => {
              if (!confirmRevoke) return;
              const { deviceId: id, label } = confirmRevoke;
              setConfirmRevoke(null);
              await handleRevoke(id, label, { startOver: false });
            }}
            {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { value: 'remove' })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {REMOVE_DEVICE_COPY.confirm}
          </button>
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(confirmSignOut)}
        onClose={() => setConfirmSignOut(null)}
        labelledBy="sign-out-device-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="sign-out-device-title" className="text-sm font-semibold text-text">
          {SIGN_OUT_DEVICE_COPY.title(confirmSignOut?.label ?? 'this device')}
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{SIGN_OUT_DEVICE_COPY.message}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmSignOut(null)}
            {...trackProps(UiElement.SETTINGS_DEVICE_SIGN_OUT_CONFIRM, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!confirmSignOut || signingOut === confirmSignOut.deviceId}
            onClick={async () => {
              if (!confirmSignOut) return;
              const { deviceId: id, label } = confirmSignOut;
              setConfirmSignOut(null);
              await handleSignOut(id, label);
            }}
            {...trackProps(UiElement.SETTINGS_DEVICE_SIGN_OUT_CONFIRM, { action: 'submit' })}
            className="px-4 py-2 bg-accent text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {SIGN_OUT_DEVICE_COPY.confirm}
          </button>
        </div>
      </ModalDialog>

      <ModalDialog
        open={confirmRemoveOthers}
        onClose={() => !removingOthers && setConfirmRemoveOthers(false)}
        labelledBy="remove-others-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="remove-others-title" className="text-sm font-semibold text-text">
          {REMOVE_OTHERS_COPY.title}
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{REMOVE_OTHERS_COPY.message}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmRemoveOthers(false)}
            disabled={removingOthers}
            {...trackProps(UiElement.SETTINGS_REMOVE_OTHERS_CONFIRM, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={removingOthers}
            onClick={async () => {
              setConfirmRemoveOthers(false);
              await handleRemoveOthers(false);
            }}
            {...trackProps(UiElement.SETTINGS_REMOVE_OTHERS_CONFIRM, { action: 'submit' })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {REMOVE_OTHERS_COPY.confirm}
          </button>
        </div>
      </ModalDialog>

      <ModalDialog
        open={historyWarning}
        onClose={() => !removingOthers && setHistoryWarning(false)}
        labelledBy="remove-others-warning-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="remove-others-warning-title" className="text-sm font-semibold text-text">
          {REMOVE_OTHERS_COPY.warningTitle}
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{REMOVE_OTHERS_COPY.warning}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setHistoryWarning(false)}
            disabled={removingOthers}
            {...trackProps(UiElement.SETTINGS_REMOVE_OTHERS_WARNING, { action: 'dismiss' })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={removingOthers}
            onClick={() => {
              setHistoryWarning(false);
              requestAccountRecoveryOpen();
            }}
            {...trackProps(UiElement.SETTINGS_REMOVE_OTHERS_WARNING, { value: 'setup_recovery' })}
            className="px-4 py-2 border border-accent text-accent rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {REMOVE_OTHERS_COPY.setUpRecovery}
          </button>
          <button
            type="button"
            disabled={removingOthers}
            onClick={() => void handleRemoveOthers(true)}
            {...trackProps(UiElement.SETTINGS_REMOVE_OTHERS_WARNING, { value: 'remove_anyway' })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {REMOVE_OTHERS_COPY.removeAnyway}
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
