import { useEffect } from 'react';
import { Lock } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { MOST_POPULAR_TIER } from '../../config/membership.config';
import { trackProps, type UiElementId } from '../../lib/analytics/analytics';

/** Name of the lowest tier that unlocks gated features (Super). */
export const UNLOCK_TIER_NAME = MOST_POPULAR_TIER.displayName;

/** Small lock shown next to a feature the member's tier does not include. */
export function LockIcon({ className = 'w-3 h-3' }: { className?: string }) {
  return <Lock className={className} aria-hidden data-testid="lock-icon" />;
}

/**
 * Explains a locked feature and offers the plans. The feature stays visible everywhere so members can
 * see what a higher tier adds; tapping it opens this instead of doing nothing or hiding it.
 */
export function UpgradeDialog({
  feature,
  detail,
  element,
  onClose,
  tierName = UNLOCK_TIER_NAME,
  title,
  seePlansLabel = 'See plans',
  onSeePlans,
}: {
  /** e.g. "Mr. OneHook picks". */
  feature: string;
  detail?: string;
  /** Telemetry element for the "See plans" / "Not now" buttons. */
  element: UiElementId;
  onClose: () => void;
  /** The lowest tier that unlocks this feature; Super unless the feature needs a higher one. */
  tierName?: string;
  /** Optional full heading override (for customized tier upgrade messaging). */
  title?: string;
  /** Optional custom CTA label (defaults to "See plans"). */
  seePlansLabel?: string;
  /** Optional custom CTA handler (defaults to navigating to /pricing). */
  onSeePlans?: () => void;
}) {
  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const article = /^[aeiou]/i.test(tierName.trim()) ? 'an' : 'a';

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      role="presentation"
      data-track-exempt="backdrop: closing is tracked by the Not now button"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-dialog-title"
        className="w-full max-w-sm rounded-2xl bg-surface-card border border-border p-5 space-y-3 text-text shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        data-track-exempt="backdrop: only stops clicks inside the dialog from closing it"
        data-testid="upgrade-dialog"
      >
        <div className="flex items-center gap-2">
          <LockIcon className="w-4 h-4 shrink-0" />
          <h2 id="upgrade-dialog-title" className="text-sm font-black">
            {title ?? `${feature} is ${article} ${tierName} feature`}
          </h2>
        </div>
        <p className="text-xs text-text-secondary leading-relaxed">
          {detail ?? `Upgrade to ${tierName} or above to unlock it.`}
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            {...trackProps(element, { action: 'dismiss' })}
            className="px-3 py-1.5 rounded-lg border border-border text-xs font-semibold cursor-pointer hover:bg-surface-hover transition-colors"
          >
            Not now
          </button>
          <button
            type="button"
            onClick={() => {
              if (onSeePlans) {
                onSeePlans();
              } else {
                onClose();
                navigate('/pricing');
              }
            }}
            {...trackProps(element)}
            className="px-3 py-1.5 rounded-lg bg-accent text-bg text-xs font-semibold cursor-pointer hover:opacity-90 transition-opacity"
          >
            {seePlansLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
