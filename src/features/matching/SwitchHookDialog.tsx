import { useState } from 'react';
import { sdkClient } from '../../api/sdk-client';
import { ModalDialog } from '../../components/common/ModalDialog';
import { useToast } from '../../components/common/Toast';
import { refreshUserStateInStore } from '../../hooks/use-api';
import { refreshArchives, totalRemainingArchives } from '../../store/archive-store';
import { useAppStore } from '../../store/app-store';
import type { ArchiveAllowance } from '../../types';
import { blocksMatching, useMatching } from './controls';

type Kind = 'UNARCHIVE' | 'USERNAME';
type SwitchAction = 'WITHDRAW_KEEP' | 'DELETE_ARCHIVE' | 'ARCHIVE' | 'RELEASE';
type Target = { kind: Kind; requestId: string; currentId: string; reserved: boolean };

export function useHookSwitch() {
  const { controls, failed, checking, refresh } = useMatching();
  const state = useAppStore((s) => s.userState);
  const { showToast } = useToast();
  const [target, setTarget] = useState<Target>();
  function intercept(kind: Kind, requestId: string) {
    if (controls?.paused) {
      showToast('Resume matching to accept a request.', 'info');
      return true;
    }
    const currentId = controls?.reservedArchiveId || controls?.activeMatchId;
    if (checking || failed || (!currentId && blocksMatching(state, controls))) {
      showToast('Refresh your connection before accepting.', 'info');
      void refresh();
      return true;
    }
    if (!currentId) return false;
    setTarget({ kind, requestId, currentId, reserved: Boolean(controls?.reservedArchiveId) });
    return true;
  }
  return { target, intercept, dismiss: () => setTarget(undefined) };
}

export function SwitchHookDialog({
  target,
  allowance,
  onClose,
  onAccepted,
}: {
  target: Target;
  allowance?: ArchiveAllowance;
  onClose: () => void;
  onAccepted: (matchId: string) => void | Promise<void>;
}) {
  const { controls, refresh, failed, checking } = useMatching();
  const state = useAppStore((s) => s.userState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [destructive, setDestructive] = useState<SwitchAction>();
  const { reserved, currentId, kind, requestId } = target;
  const changed =
    checking ||
    failed ||
    controls?.paused ||
    currentId !== (reserved ? controls?.reservedArchiveId : controls?.activeMatchId);
  const canArchive = state?.matching?.status === 'ON' && totalRemainingArchives(allowance) > 0;
  const sync = () => Promise.allSettled([refresh(), refreshUserStateInStore(), refreshArchives()]);
  async function accept(action: SwitchAction) {
    if (busy || changed || error) return;
    setBusy(true);
    let next: string;
    try {
      const result = await sdkClient.switchHook({ kind, requestId, currentId, action });
      next = result.matchId;
    } catch {
      setError(true);
      await sync();
      setBusy(false);
      return;
    }
    await sync();
    onClose();
    await onAccepted(next);
  }
  const button =
    'w-full rounded-xl p-3 font-semibold text-sm bg-surface hover:bg-surface-hover disabled:opacity-50';
  return (
    <ModalDialog
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      labelledBy="switch-title"
      className="max-w-sm"
    >
      <div className="p-5 space-y-3 text-text">
        <h2 id="switch-title" className="text-base font-bold">
          {destructive ? 'Delete this chat for both of you?' : 'Switch connections?'}
        </h2>
        {error || changed ? (
          <p role="alert">
            Couldn’t confirm this switch. Check your current chat and requests before trying again.
          </p>
        ) : (
          <>
            <p className="text-sm text-text-secondary">
              There’s no timer. Accepting immediately clears both people’s other pending likes,
              roses and ordinary hook requests. Unrelated archives and requests to reopen them stay.
            </p>
            {destructive ? (
              <>
                <p className="text-sm">
                  This permanently deletes{' '}
                  {reserved ? 'the archived chat you asked to reopen' : 'your current chat'} and
                  accepts the new connection.
                </p>
                <button
                  type="button"
                  className={button + ' text-red-500'}
                  disabled={busy}
                  onClick={() => void accept(destructive)}
                  data-track-exempt="disabled: confirm private switch"
                >
                  Delete and accept
                </button>
              </>
            ) : (
              <>
                <p className="text-sm">
                  {reserved
                    ? 'Withdraw your outgoing request and keep the archive at no extra cost, or permanently delete that archive.'
                    : canArchive
                      ? 'Archiving your current chat uses one archive and keeps it read-only.'
                      : 'You can’t archive your current chat right now.'}
                </p>
                {(reserved || canArchive) && (
                  <button
                    type="button"
                    className={button + ' text-ig-blue'}
                    disabled={busy}
                    onClick={() => void accept(reserved ? 'WITHDRAW_KEEP' : 'ARCHIVE')}
                    data-track-exempt="disabled: switch connection"
                  >
                    {reserved ? 'Withdraw and keep' : 'Archive and accept'}
                  </button>
                )}
                <button
                  type="button"
                  className={button + ' text-red-500'}
                  disabled={busy}
                  onClick={() => setDestructive(reserved ? 'DELETE_ARCHIVE' : 'RELEASE')}
                  data-track-exempt="disabled: review deletion"
                >
                  {reserved ? 'Delete archive' : 'End current chat'}
                </button>
              </>
            )}
          </>
        )}
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={onClose}
          data-track-exempt="disabled: cancel switch"
        >
          Cancel
        </button>
      </div>
    </ModalDialog>
  );
}
