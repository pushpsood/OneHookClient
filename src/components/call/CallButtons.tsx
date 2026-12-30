import { useEffect, useState } from 'react';
import { Lock, Phone, Video } from 'lucide-react';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { callButtonLabel, handleCallTap } from '../../lib/call-eligibility';
import { ICON_SECTION } from '../../lib/icon-tokens';

/**
 * The audio / video call buttons shown in a conversation header.
 *
 * Two independent states:
 *  - `disabled` — a call is already in progress for this conversation; the buttons are inert.
 *  - `locked` — calling is not yet allowed (the backend gate, e.g. "message first"). The buttons stay
 *    VISIBLE and remain real, deliberate controls: a tap still emits `chat.call` / `chat.video_call`
 *    (telemetry fires through the delegated tracker, which ignores only truly `disabled` controls),
 *    but instead of starting a call it reveals the explanation. A lock badge, a tooltip, and an
 *    on-demand hint (announced via `role="status"`) explain WHY, and the `aria-label` carries the
 *    reason, e.g. "Voice call, locked. Calling unlocks once you have both sent a message".
 *
 * Locked is NOT implemented with `disabled`: a disabled control would be dropped by the telemetry
 * tracker and would hide the deliberate-press signal we want to keep.
 */
export function CallButtons({
  onAudio,
  onVideo,
  disabled,
  locked = false,
  lockMessage = '',
  peerName,
}: {
  onAudio: () => void;
  onVideo: () => void;
  disabled?: boolean;
  locked?: boolean;
  lockMessage?: string;
  peerName: string;
}) {
  // Keep the reason accessible without making a locked call stretch the entire toolbar.
  const [explain, setExplain] = useState(false);
  useEffect(() => {
    if (!explain) return;
    const timeout = window.setTimeout(() => setExplain(false), 5000);
    return () => window.clearTimeout(timeout);
  }, [explain]);

  const audioLabel = callButtonLabel('audio', peerName, locked, lockMessage);
  const videoLabel = callButtonLabel('video', peerName, locked, lockMessage);

  const lockedClass = locked ? 'text-text-muted' : 'text-text hover:bg-surface-hover';
  const baseClass =
    `relative ${ICON_SECTION.toolbar.subHeaderButton} disabled:opacity-40 disabled:cursor-not-allowed`;

  const tap = (start: () => void) =>
    handleCallTap({ locked, start, explain: () => setExplain(true) });

  return (
    <div className="relative flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => tap(onAudio)}
          disabled={disabled}
          {...trackProps(UiElement.CHAT_CALL)}
          className={`${baseClass} ${lockedClass}`}
          title={locked ? lockMessage : `Audio call ${peerName}`}
          aria-label={audioLabel}
        >
          <Phone className={ICON_SECTION.toolbar.subHeaderIcon} />
          {locked && (
            <Lock
              className={ICON_SECTION.toolbar.lockBadge}
              aria-hidden="true"
            />
          )}
        </button>
        <button
          type="button"
          onClick={() => tap(onVideo)}
          disabled={disabled}
          {...trackProps(UiElement.CHAT_VIDEO_CALL)}
          className={`${baseClass} ${lockedClass}`}
          title={locked ? lockMessage : `Video call ${peerName}`}
          aria-label={videoLabel}
        >
          <Video className={ICON_SECTION.toolbar.subHeaderIcon} />
          {locked && (
            <Lock
              className={ICON_SECTION.toolbar.lockBadge}
              aria-hidden="true"
            />
          )}
        </button>
      </div>
      {locked && (
        <p
          role="status"
          className={explain
            ? 'absolute right-0 top-full z-10 mt-2 w-56 rounded-xl border border-border bg-surface-card p-3 text-xs leading-relaxed text-text shadow-lg'
            : 'sr-only'}
        >
          {lockMessage}
        </p>
      )}
    </div>
  );
}
