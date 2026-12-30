import { MatchingOptions } from '../matching/MatchingOptions';
import { useMatching } from '../matching/controls';
import { useEffect, useState } from 'react';
import { AlertTriangle, Heart } from 'lucide-react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { SubscriptionTier, type UserProfile, type UserStateSnapshot } from '../../types';
import { hasDiscoveryAccess } from '../../lib/app-mode';
import { useToast } from '../../components/common/Toast';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { MembershipCompareModal } from '../profile/MembershipCompareModal';
import { MATCHING_COPY, draftNotice, gapCopy, useMatchingMode } from './matching-mode';
import { ICON_SECTION } from '../../lib/icon-tokens';

/**
 * Settings → Matching (docs/chat-only-profiles.md §12). Turning matching on builds the matching profile
 * (in Profile) and then enables it, listing whatever the profile still lacks; turning it off asks for
 * confirmation and explains which matching data is erased.
 */
export function MatchingSettingsCard({
  user,
  userState,
  onChanged,
  onOpenMatchingProfile,
}: {
  user: UserProfile;
  userState: UserStateSnapshot | null;
  /** Re-read the state and profile after a mode change. */
  onChanged: () => Promise<void> | void;
  onOpenMatchingProfile?: () => void;
}) {
  const { showToast } = useToast();
  const { busy, gaps, enable, disable } = useMatchingMode(user.id, onChanged);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { controls } = useMatching();
  const status = userState?.matching.status ?? 'OFF';
  const hasDraft = Boolean(user.matchingStatus);
  const discoveryEligible = hasDiscoveryAccess(userState);
  const infinityTierName = subscriptionTierDisplayName(SubscriptionTier.INFINITY);

  const turnOn = async () => {
    setMessage(null);
    const result = await enable(user.editToken);
    if (result.ok) showToast('Matching is on.', 'success');
    else setMessage(result.message);
  };

  const turnOff = async () => {
    const ok = await disable();
    setConfirmOpen(false);
    if (ok) {
      showToast(
        status === 'ON' ? 'Matching is turning off. Your chats are not affected.' : 'Your matching draft is being removed.',
        'info'
      );
    } else {
      showToast("We couldn't turn matching off. Please try again.", 'error');
    }
  };

  // Escape closes the confirmation, like every other dialog here.
  useEffect(() => {
    if (!confirmOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setConfirmOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmOpen]);

  return (
    <div className="bg-surface-card border border-border p-4 sm:p-6 rounded-2xl space-y-4" data-testid="matching-settings">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1 min-w-[min(100%,8.5rem)] flex-1">
          <h3 className="text-base font-bold text-text flex items-center gap-2">
            <Heart className={`${ICON_SECTION.section.headingIcon} text-accent shrink-0`} aria-hidden="true" />
            {status === 'ON' ? MATCHING_COPY.onTitle : status === 'ERASING' ? MATCHING_COPY.erasingTitle : MATCHING_COPY.offTitle}
          </h3>
          <p className="text-xs text-text-secondary leading-relaxed max-w-md">
            {status === 'ON'
              ? controls?.paused ? 'Your profile stays hidden while matching is paused.'
                : controls?.activeMatchId || controls?.reservedArchiveId ? 'Discover and Likes are hidden while your connection is occupied.'
                : discoveryEligible
                ? MATCHING_COPY.onBody
                : `Your account has matching on, but Discovery on web is exclusive to ${infinityTierName}. You can still view Likes, Hook requests, and Archive requests.`
              : status === 'ERASING'
                ? MATCHING_COPY.erasingBody
                : discoveryEligible
                  ? MATCHING_COPY.offBody
                  : `Discovery and matching on web are exclusive to ${infinityTierName}. Upgrade to ${infinityTierName} to browse Discovery and enable matching on web.`}
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-surface border border-border text-text-secondary">
            {status === 'ON' ? 'On' : status === 'ERASING' ? 'Turning off' : 'Off'}
          </span>
          {status !== 'ERASING' && (status === 'ON' || discoveryEligible) && (
            <button
              type="button"
              role="switch"
              aria-checked={status === 'ON'}
              aria-label={status === 'ON' ? 'Disable matching' : 'Enable matching'}
              disabled={busy}
              onClick={() => {
                if (status === 'ON') {
                  setConfirmOpen(true);
                } else if (hasDraft || !onOpenMatchingProfile) {
                  void turnOn();
                } else {
                  onOpenMatchingProfile();
                }
              }}
              {...(status === 'ON'
                ? trackProps(UiElement.SETTINGS_MATCHING_DISABLE)
                : hasDraft || !onOpenMatchingProfile
                  ? trackProps(UiElement.SETTINGS_MATCHING_ENABLE)
                  : trackProps(UiElement.SETTINGS_MATCHING_PROFILE_OPEN))}
              className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                status === 'ON' ? 'bg-ig-blue' : 'bg-border'
              }`}
            >
              <span
                aria-hidden="true"
                className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                  status === 'ON' ? 'translate-x-5' : ''
                }`}
              />
            </button>
          )}
        </div>
      </div>

      <MatchingOptions onChanged={onChanged} />
      {!controls?.paused && status === 'ON' && discoveryEligible && userState?.discoveryPaused && (
        <p className="text-xs text-text-secondary">
          Discover is paused while your connection is occupied.
        </p>
      )}

      {status === 'OFF' && hasDraft && (
        <p className="text-xs text-text-secondary leading-relaxed" data-testid="draft-notice">
          {draftNotice(user.draftExpiresAt)}
        </p>
      )}

      {gaps.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-red-600 space-y-0.5" aria-label="What your matching profile still needs">
          {gaps.map((g) => (
            <li key={g}>{gapCopy(g)}</li>
          ))}
        </ul>
      )}
      {message && gaps.length === 0 && (
        <p className="text-xs text-red-600" role="alert">
          {message}
        </p>
      )}

      {status !== 'ERASING' && (
        <div className="flex flex-wrap gap-2">
          {!discoveryEligible && (
            <button
              type="button"
              onClick={() => setCompareOpen(true)}
              {...trackProps(UiElement.PROFILE_UPGRADE_OPEN)}
              className="py-2.5 px-4 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity cursor-pointer"
            >
              Upgrade to {infinityTierName}
            </button>
          )}
          {discoveryEligible && status === 'OFF' && hasDraft && (
            <button
              type="button"
              onClick={() => void turnOn()}
              disabled={busy}
              {...trackProps(UiElement.SETTINGS_MATCHING_ENABLE)}
              className="py-2.5 px-4 bg-accent text-bg text-xs font-semibold rounded-xl hover:opacity-90 transition-opacity disabled:opacity-40 cursor-pointer"
            >
              {busy ? 'Getting your matches ready…' : 'Turn on matching'}
            </button>
          )}
          {discoveryEligible && onOpenMatchingProfile && (
            <button
              type="button"
              onClick={onOpenMatchingProfile}
              {...trackProps(UiElement.SETTINGS_MATCHING_PROFILE_OPEN)}
              className={`py-2.5 px-4 text-xs font-semibold rounded-xl transition-colors cursor-pointer ${
                status === 'OFF' && !hasDraft
                  ? 'bg-accent text-bg hover:opacity-90'
                  : 'border border-border text-text hover:bg-surface-hover'
              }`}
            >
              {status === 'OFF' && !hasDraft ? 'Turn on matching' : 'Edit matching profile'}
            </button>
          )}
          {(status === 'ON' || hasDraft) && (
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={busy}
              {...trackProps(UiElement.SETTINGS_MATCHING_DISABLE)}
              className="py-2.5 px-4 border border-border text-xs font-semibold rounded-xl text-red-500 hover:bg-red-500/10 transition-colors disabled:opacity-40 cursor-pointer"
            >
              {status === 'ON' ? 'Turn off matching' : 'Delete draft'}
            </button>
          )}
        </div>
      )}

      <MembershipCompareModal open={compareOpen} onClose={() => setCompareOpen(false)} />

      {confirmOpen && (
        <div
          className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6"
          onClick={() => setConfirmOpen(false)}
          data-track-exempt="backdrop: click-away that cancels the turn-off dialog; the Cancel control (settings.matching_disable_confirm dismiss) is tracked."
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="matching-off-title"
            aria-describedby="matching-off-body"
            className="max-w-md w-full max-h-[90dvh] overflow-y-auto bg-surface-card text-text border border-border p-5 sm:p-8 space-y-5 shadow-2xl rounded-2xl"
            onClick={(e) => e.stopPropagation()}
            data-track-exempt="backdrop: modal container; stops backdrop dismissal, not an interactive control."
          >
            <div className="flex items-center gap-3 text-red-500">
              <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
              <h3 id="matching-off-title" className="text-xl font-bold text-text">
                {status === 'ON' ? MATCHING_COPY.disableDialogTitle : 'Delete your matching draft?'}
              </h3>
            </div>
            <p id="matching-off-body" className="text-xs text-text-secondary leading-relaxed">
              {status === 'ON'
                ? MATCHING_COPY.disableDialogBody
                : 'Your unfinished matching profile and its photos are erased. Your chats and hooks are not affected.'}
            </p>
            <div className="flex items-center gap-3 pt-2 border-t border-border">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmOpen(false)}
                disabled={busy}
                {...trackProps(UiElement.SETTINGS_MATCHING_DISABLE_CONFIRM, { action: 'dismiss' })}
                className="flex-1 py-3 border border-border text-xs font-semibold rounded-xl hover:bg-surface-hover transition-colors text-text cursor-pointer"
              >
                {status === 'ON' ? 'Keep matching' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void turnOff()}
                disabled={busy}
                {...trackProps(UiElement.SETTINGS_MATCHING_DISABLE_CONFIRM)}
                className="flex-1 py-3 bg-red-600 text-white text-xs font-semibold rounded-xl hover:bg-red-700 transition-colors disabled:opacity-40 cursor-pointer"
              >
                {busy ? 'Turning off…' : status === 'ON' ? MATCHING_COPY.disableConfirm : 'Delete draft'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
