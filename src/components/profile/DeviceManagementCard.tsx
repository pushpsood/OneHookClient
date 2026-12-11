import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader, MonitorSmartphone, ShieldCheck, History, Trash2, RotateCcw } from 'lucide-react';
import { ChatEncryptionManager, type DeviceOverview } from '../../lib/chat-encryption';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../common/Toast';
import { HistoryRecoveryModal } from '../chat/HistoryRecoveryModal';
import { SecondPasskeyNudge } from './SecondPasskeyNudge';
import { ModalDialog } from '../common/ModalDialog';
import { StartOverDialog } from './StartOverDialog';
import { onAccountChanged } from '../../lib/account-events';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { getCognitoAuth } from '../../lib/cognito-auth';

export const REMOVE_DEVICE_COPY = {
  message:
    'This signs that device out and stops new messages reaching it. Anything already on it stays there. If someone else has it, choose Start over so they can’t read new messages with the key it already has.',
  signOutOthers: 'Also sign out all my other devices',
  signOutOthersHint: 'You’ll need to sign in again here too.',
  removed: 'Device removed.',
  signedOutEverywhere: 'Device removed and all your devices are signed out. Sign in again to continue.',
  removeAndStartOver: 'Remove and start over',
} as const;

/**
 * Shows the devices registered for end-to-end encrypted chat (wire v2), the account-history key
 * status, and lets the member remove a device (OneHookBackend docs/history-restore-plan.md §5.13).
 * Removing signs that device out (the backend ends its session), deletes its entry, push tokens and
 * history-key copies, and stops it registering again with the same id. Optionally every device is
 * signed out (Cognito global sign-out), and for a lost device Start over is offered.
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
  const [signOutOthers, setSignOutOthers] = useState(false);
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
      setError(err instanceof Error ? err.message : 'Could not load your devices.');
    } finally {
      setLoading(false);
    }
  }, [manager]);

  useEffect(() => {
    void load();
    // A reset or recovery change elsewhere in settings changes this browser's status.
    return onAccountChanged((change) => {
      if (change === 'history-reset' || change === 'recovery') void load();
    });
  }, [load]);

  const handleRevoke = useCallback(
    async (deviceId: string, options: { signOutEverywhere: boolean; startOver: boolean }) => {
      if (!manager) return;
      try {
        setRevoking(deviceId);
        await manager.revokeDevice(deviceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not remove the device.', 'error');
        setRevoking(null);
        return;
      }
      setRevoking(null);
      if (options.signOutEverywhere) {
        // After the revoke: Cognito global sign-out ends every session, this one too.
        try {
          await getCognitoAuth().logout({ global: true });
        } catch {
          /* signed out locally at least */
        }
        useAppStore.getState().logout();
        showToast(REMOVE_DEVICE_COPY.signedOutEverywhere, 'info');
        return;
      }
      showToast(REMOVE_DEVICE_COPY.removed, 'success');
      if (options.startOver) setStartOverOpen(true);
      await load();
    },
    [manager, showToast, load]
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
    <div className="border border-border p-8 space-y-8 bg-surface-card text-text">
      <div className="flex items-center gap-3">
        <MonitorSmartphone className={`${ICON_SECTION.section.headingIcon} text-accent`} />
        <div>
          <div className="text-[10px] uppercase tracking-[0.3em] font-black text-accent">
            Chat Devices
          </div>
          <p className="mt-1 text-xs opacity-50 leading-relaxed">
            Devices that can read your end-to-end encrypted chats. Revoke any you no longer use.
          </p>
        </div>
      </div>

      {/* History key status */}
      <div className="flex items-start gap-3 pt-4 border-t border-border">
        <History className={`${ICON_SECTION.section.rowIcon} mt-0.5 text-text-muted`} />
        <div className="space-y-2">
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
                className="flex items-center justify-between gap-4 p-4 border border-border bg-surface"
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
                  <button
                    onClick={() =>
                      setConfirmRevoke({
                        deviceId: device.deviceId,
                        label: device.displayName || `${device.platform} device`,
                      })
                    }
                    disabled={revoking === device.deviceId}
                    {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE, { targetId: device.deviceId })}
                    className="py-2 px-4 border border-border text-text hover:bg-surface-hover text-[10px] uppercase tracking-[0.2em] font-bold hover:border-red-500 hover:text-red-500 transition-colors disabled:opacity-50 inline-flex items-center gap-2 shrink-0"
                  >
                    {revoking === device.deviceId ? (
                      <Loader className={`${ICON_SECTION.section.actionIcon} animate-spin`} />
                    ) : (
                      <Trash2 className={ICON_SECTION.section.actionIcon} />
                    )}
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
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
        className="w-full max-w-sm rounded-2xl bg-surface-card border border-border p-6 space-y-4 shadow-2xl"
      >
        <h3 id="revoke-device-title" className="text-sm font-semibold text-text">
          Remove {confirmRevoke?.label ?? 'device'}?
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">{REMOVE_DEVICE_COPY.message}</p>
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={signOutOthers}
            onChange={(e) => setSignOutOthers(e.target.checked)}
            data-track-exempt="duplicate: the choice is reported with the Remove device tap (settings.device_revoke value)"
            className="mt-0.5 w-4 h-4 accent-accent shrink-0"
          />
          <span className="min-w-0">
            <span className="block text-xs text-text">{REMOVE_DEVICE_COPY.signOutOthers}</span>
            <span className="block text-[11px] text-text-muted">{REMOVE_DEVICE_COPY.signOutOthersHint}</span>
          </span>
        </label>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => {
              setConfirmRevoke(null);
              setSignOutOthers(false);
            }}
            {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { action: 'dismiss', targetId: confirmRevoke?.deviceId })}
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover"
          >
            Cancel
          </button>
          {/* For a lost or stolen device. Not offered with "sign out all", which signs this browser out too. */}
          {!signOutOthers && (
          <button
            type="button"
            disabled={!confirmRevoke || revoking === confirmRevoke.deviceId}
            onClick={async () => {
              if (!confirmRevoke) return;
              const id = confirmRevoke.deviceId;
              setConfirmRevoke(null);
              await handleRevoke(id, { signOutEverywhere: false, startOver: true });
            }}
            {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { value: 'remove_start_over', targetId: confirmRevoke?.deviceId })}
            className="px-4 py-2 border border-red-600 text-red-600 rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {REMOVE_DEVICE_COPY.removeAndStartOver}
          </button>
          )}
          <button
            type="button"
            disabled={!confirmRevoke || revoking === confirmRevoke.deviceId}
            onClick={async () => {
              if (!confirmRevoke) return;
              const id = confirmRevoke.deviceId;
              const everywhere = signOutOthers;
              setConfirmRevoke(null);
              setSignOutOthers(false);
              await handleRevoke(id, { signOutEverywhere: everywhere, startOver: false });
            }}
            {...trackProps(UiElement.SETTINGS_DEVICE_REVOKE_CONFIRM, { value: signOutOthers ? 'remove_sign_out_all' : 'remove', targetId: confirmRevoke?.deviceId })}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50"
          >
            Remove device
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
