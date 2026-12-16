import { useState } from 'react';
import { ModalDialog } from '../../components/common/ModalDialog';
import type { DiscoveryCategory } from '../../api/matching';
import { useToast } from '../../components/common/Toast';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { CategoryChips, DiscoveryEmptyState } from '../discovery/DiscoveryEmptyState';

export const MATCHING_INTRO_COPY = {
  title: 'Matching is off',
  body: 'Turn it on to build a matching profile and meet new people. Your chats and hooks stay as they are.',
  turnOn: 'Turn on matching',
  shouldIJoin: 'Should I sign up for matching?',
  hide: 'Hide matching screen',
  erasing: 'Matching is being turned off. You can turn it on again once that finishes.',
  locked: 'Opt in to get access',
  hidden: 'Matching hidden. You can show it again in Settings > General.',
  hideFailed: 'We couldn’t hide Matching. Please try again.',
  guideTitle: 'Should I sign up for matching?',
  guideBody:
    'Turn on matching if you want introductions. You’ll create a separate dating profile and choose your preferences. When you have a free connection slot, your profile can appear in Discover.',
  chatOnly:
    'Prefer to chat with people you know? Leave matching off. You can still add someone by username, message them and make calls.',
} as const;

/** The categories Discover shows a member without a deck of their own: "For you" plus locked chips. */
const PREVIEW_CATEGORY: DiscoveryCategory = 'ALL';
const PREVIEW_AVAILABLE: DiscoveryCategory[] = ['ALL'];

const PRIMARY_BUTTON =
  'w-full min-h-12 rounded-xl bg-accent text-bg text-sm font-semibold hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

/**
 * Discover's category chips as this member would see them ("For you" selected, the rest locked), but
 * every chip only reports matching_intro.locked_tap and calls `onLocked`.
 */
export function LockedDiscoverChips({ onLocked }: { onLocked: () => void }) {
  return (
    <CategoryChips
      value={PREVIEW_CATEGORY}
      available={PREVIEW_AVAILABLE}
      onPick={() => onLocked()}
      trackAttrsFor={() => trackProps(UiElement.MATCHING_INTRO_LOCKED_TAP)}
    />
  );
}

/**
 * The Matching tab of a chat-only member (screen MATCHING_INTRO): a locked preview of the real
 * Discover screen in its empty state, built from the same pieces (DiscoveryEmptyState, CategoryChips).
 * The empty state carries the "Matching is off" message and the three actions; every other control
 * looks the same as on Discover but only says "Opt in to get access" (tracked as
 * matching_intro.locked_tap, never as its discover.* id).
 *
 * It calls nothing itself: no /matching/* route may be called while matching is off, which is why the
 * real DiscoveryView (it reads the rose quota on mount) is not mounted here.
 */
export function MatchingIntroView({
  erasing,
  onTurnOn,
  onHide,
}: {
  /** Matching is ERASING after an opt-out: turning it on waits until that finishes. */
  erasing: boolean;
  /** Opens the matching profile builder. */
  onTurnOn: () => void;
  /** Hides the Matching tab (SetMatchingTabHidden), leaving Chat, Profile and Settings. */
  onHide: () => void;
}) {
  const [guideOpen, setGuideOpen] = useState(false);
  const { showToast } = useToast();

  const locked = () => showToast(MATCHING_INTRO_COPY.locked, 'info');

  return (
    <section
      aria-labelledby="matching-intro-title"
      className="h-full overflow-y-auto"
      data-testid="matching-intro"
    >
      <DiscoveryEmptyState
        titleId="matching-intro-title"
        chips={<LockedDiscoverChips onLocked={locked} />}
        title={MATCHING_INTRO_COPY.title}
        message={MATCHING_INTRO_COPY.body}
      >
        {erasing && (
          <p className="text-xs text-text-secondary leading-relaxed" role="status">
            {MATCHING_INTRO_COPY.erasing}
          </p>
        )}
        <div className="pt-3 flex flex-col gap-3" data-testid="matching-intro-actions">
          <button
            type="button"
            onClick={onTurnOn}
            disabled={erasing}
            {...trackProps(UiElement.MATCHING_INTRO_TURN_ON)}
            className={PRIMARY_BUTTON}
          >
            {MATCHING_INTRO_COPY.turnOn}
          </button>
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            {...trackProps(UiElement.MATCHING_INTRO_SHOULD_I_JOIN)}
            aria-haspopup="dialog"
            className="w-full min-h-12 rounded-xl border border-border text-sm font-medium hover:bg-surface-hover transition-colors cursor-pointer"
          >
            {MATCHING_INTRO_COPY.shouldIJoin}
          </button>
          <button
            type="button"
            onClick={onHide}
            {...trackProps(UiElement.MATCHING_INTRO_HIDE)}
            className="w-full min-h-11 text-sm font-medium text-text-secondary hover:text-text hover:underline cursor-pointer"
          >
            {MATCHING_INTRO_COPY.hide}
          </button>
        </div>
      </DiscoveryEmptyState>

      <ModalDialog
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        labelledBy="matching-guide-title"
        className="max-w-sm"
      >
        <div className="overflow-y-auto p-5 sm:p-6 space-y-4">
          <h2 id="matching-guide-title" className="text-lg font-bold">
            {MATCHING_INTRO_COPY.guideTitle}
          </h2>
          <p className="text-sm text-text-secondary leading-relaxed">
            {MATCHING_INTRO_COPY.guideBody}
          </p>
          <p className="text-sm text-text-secondary leading-relaxed">
            {MATCHING_INTRO_COPY.chatOnly}
          </p>
          <button
            type="button"
            autoFocus
            onClick={() => setGuideOpen(false)}
            {...trackProps(UiElement.MATCHING_INTRO_SHOULD_I_JOIN, { action: 'dismiss' })}
            className={PRIMARY_BUTTON}
          >
            OK
          </button>
        </div>
      </ModalDialog>
    </section>
  );
}
