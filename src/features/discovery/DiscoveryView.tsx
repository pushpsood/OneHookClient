import { useMatching } from '../matching/controls';
import type { DeckTiming } from './deck-timing';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BellRing, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { DiscoveryCandidate, UserProfile } from '../../types';
import { hasDiscoveryAccess } from '../../lib/app-mode';
import type { ApiError } from '../../lib/api-client';
import { errorMessage } from '../../lib/api-errors';
import { DISCOVER_LOAD_FAILED_COPY } from '../../hooks/use-api';
import type { LikeTargetType } from '../../api/rest';
import { MatchingApi, type DiscoveryCategory } from '../../api/matching';
import { useAppStore } from '../../store/app-store';
import { useArchiveStore } from '../../store/archive-store';
import {
  buildHookFormingPrompt,
  markFirstLikeConfirmedToday,
  totalPendingCount,
  type HookFormingPromptSpec,
} from '../../lib/hook-forming-guard';
import { HookFormingGuardDialog } from '../chat/LetHookGoDialog';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { UpgradeDialog } from '../../components/common/LockedFeature';
import { CATEGORY_LABELS, CategoryChips, DiscoveryEmptyState } from './DiscoveryEmptyState';
import { DiscoveryCard, discoveryCardColumn } from './DiscoveryCard';
import { CommentComposer } from './CommentComposer';
import { MatchPreferencesDialog } from './MatchPreferencesDialog';
import { DiscoverySneakPeek } from './DiscoverySneakPeek';
import { BoostDialog, BoostHeaderPill, PendingNoticeDialog } from './WalletDialogs';
import type { LikeTarget } from './like-target';
import {
  trackCardImpression,
  trackCardSwipe,
  UiElement,
  trackProps,
} from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

/**
 * DiscoveryView — ONE profile at a time, matched to the iOS discovery experience.
 *
 * There is intentionally no stories tray, no "suggested for you" sidebar, and no prev/next skipping:
 * the only way past the current profile is to act on it — PASS, LIKE (comment on an element), or
 * ROSE (a daily-limited super-like on the whole profile). Acting removes the profile from the deck,
 * so the next one appears. This mirrors iOS's single-card deck and keeps discovery deliberate.
 */
export function DiscoveryView({
  candidate: currentCandidate,
  timing,
  topics,
  onClearTopics,
  onUndo,
  swipePending,
  loading,
  error,
  currentUser,
  onRetry,
  onPass,
  onLike,
  onOpenRequests,
  onOpenArchives,
  category = 'ALL',
  availableCategories = ['ALL'],
  onCategoryChange,
}: {
  key?: string;
  candidate?: DiscoveryCandidate;
  timing?: DeckTiming;
  topics?: string[];
  onClearTopics?: () => void;
  onUndo?: () => void;
  swipePending?: boolean;
  loading: boolean;
  error?: ApiError | null;
  currentUser?: UserProfile | null;
  onRetry: () => void;
  /** PASS the candidate (LEFT). */
  onPass: (targetId: string) => Promise<void>;
  /** LIKE/ROSE the candidate (RIGHT) with a comment on a specific element (or the whole profile for a rose). */
  onLike: (
    targetId: string,
    comment: string,
    likeTargetType: LikeTargetType,
    likeTargetRef?: string,
    likeKind?: 'LIKE' | 'ROSE'
  ) => Promise<void>;
  onOpenRequests?: () => void;
  onOpenArchives?: () => void;
  /** Applied discovery category and the ones this member may pick (from the backend). */
  category?: DiscoveryCategory;
  availableCategories?: DiscoveryCategory[];
  onCategoryChange?: (category: DiscoveryCategory) => void;
}) {
  const { controls } = useMatching();
  const userState = useAppStore((s) => s.userState);
  const allowance = useArchiveStore((s) => s.list?.allowance);
  const discoveryEligible = hasDiscoveryAccess(userState);
  const result = error ? 'ERROR' : currentCandidate ? 'CARD' : 'EMPTY';
  useEffect(() => {
    if (loading || !timing || document.hidden) return;
    // Let React commit the first terminal state before sampling the next frame.
    const frame = requestAnimationFrame(() => { if (!document.hidden) timing.displayed(result); });
    return () => cancelAnimationFrame(frame);
  }, [loading, timing, result]);

  const scroller = useRef<HTMLDivElement>(null);
  const [boostOpen, setBoostOpen] = useState(false);
  const [pendingNoticeOpen, setPendingNoticeOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [guardPrompt, setGuardPrompt] = useState<HookFormingPromptSpec | null>(null);
  const [guardBusy, setGuardBusy] = useState(false);
  const [pendingComment, setPendingComment] = useState<string | null>(null);

  // The element being commented on (composer open). `kind` distinguishes a normal like from a rose.
  const [activeComposer, setActiveComposer] = useState<{
    candidateId: string;
    target: LikeTarget;
    displayName: string;
    kind: 'like' | 'rose';
  } | null>(null);

  const [rosesRemaining, setRosesRemaining] = useState<number | null>(null);

  const pendingTotal = totalPendingCount(userState?.pending);

  // Likes and their count belong to the app navigation.
  useEffect(() => {
    if (!discoveryEligible) return;
    let active = true;
    MatchingApi.rosesRemaining()
      .then((r) => active && setRosesRemaining(r.remaining))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [discoveryEligible]);

  // Impression for the currently shown profile, emitted with its dwell (time on screen) when the
  // card is replaced or the view unmounts — this `durationMs` drives GCP's dwell-velocity scoring.
  useEffect(() => {
    if (!discoveryEligible || !currentCandidate) return;
    if (scroller.current) scroller.current.scrollTop = 0;
    const id = currentCandidate.id;
    const shownAt = Date.now();
    return () => {
      trackCardImpression(id, 0, Date.now() - shownAt);
    };
  }, [currentCandidate?.id, discoveryEligible]);

  const displayName = currentCandidate?.name || 'this person';

  const handlePass = () => {
    if (!currentCandidate || swipePending) return;
    void onPass(currentCandidate.id);
  };

  const handleOpenComposer = (target: LikeTarget) => {
    if (!currentCandidate) return;
    setActiveComposer({ candidateId: currentCandidate.id, target, displayName, kind: 'like' });
  };

  const handleRose = () => {
    if (!currentCandidate || rosesRemaining === 0) return;
    setActiveComposer({
      candidateId: currentCandidate.id,
      // A rose is on the whole profile (BIO target, like iOS's rose composer).
      target: { type: 'BIO', label: 'Profile', preview: currentCandidate.bio },
      displayName,
      kind: 'rose',
    });
  };

  const sendLikeNow = async (comment: string) => {
    if (!activeComposer) return;
    const { candidateId, target, kind } = activeComposer;
    // Throws propagate to the composer so a rejected like/rose keeps it open and does NOT advance.
    await onLike(candidateId, comment, target.type, target.ref, kind === 'rose' ? 'ROSE' : 'LIKE');
    trackCardSwipe(kind === 'rose' ? 'up' : 'right', candidateId);
    if (kind === 'rose') {
      setRosesRemaining((n) => (typeof n === 'number' ? Math.max(0, n - 1) : n));
    }
    setActiveComposer(null);
  };

  const handleSubmitComment = async (comment: string) => {
    if (!activeComposer) return;
    const firstLikePrompt = buildHookFormingPrompt(
      'firstLike',
      userState,
      allowance,
      activeComposer.displayName, Boolean(controls)
    );
    if (firstLikePrompt) {
      setPendingComment(comment);
      setGuardPrompt(firstLikePrompt);
      return;
    }
    await sendLikeNow(comment);
  };

  // Every member sees every category. The ones their tier does not include carry a lock and open the
  // upgrade prompt; the backend's availableCategories decides which are open.
  const selector = !topics?.length && onCategoryChange ? (
    <CategorySelector
      value={category}
      available={availableCategories}
      onChange={onCategoryChange}
    />
  ) : null;

  const headerBar = (
    <div className="w-full max-w-[500px] mx-auto px-4 pt-3 pb-1 flex items-center justify-between gap-2 flex-wrap">
      <h1 className="text-2xl font-semibold tracking-tight">Discover</h1>
      <div
        role="group"
        aria-label="Discovery controls"
        className="flex items-center gap-1.5 flex-wrap ml-auto"
      >
        {onUndo && (
          <button
            type="button"
            onClick={onUndo}
            disabled={swipePending}
            aria-label="Undo last pass"
            title="Undo pass"
            // TODO(telemetry-parity): switch to UiElement.DISCOVER_UNDO_BUTTON once enabled on web.
            data-track-exempt="disabled: pending telemetry web parity enablement for discover.undo_button"
            className={`${ICON_SECTION.toolbar.pillButton} min-w-10 min-h-10`}
          >
            <RotateCcw className={ICON_SECTION.toolbar.pillIcon} />
          </button>
        )}
        {pendingTotal > 0 && (
          <button
            type="button"
            onClick={() => setPendingNoticeOpen(true)}
            aria-label={`${pendingTotal} pending requests`}
            // TODO(telemetry-parity): switch to UiElement.DISCOVER_PENDING_NOTICE_OPEN once enabled on web.
            data-track-exempt="disabled: pending telemetry web parity enablement for discover.pending_notice_open"
            className="h-10 inline-flex items-center gap-1 px-2.5 rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs font-semibold cursor-pointer"
          >
            <BellRing className={ICON_SECTION.toolbar.pillIcon} />
            <span>{pendingTotal}</span>
          </button>
        )}
        <BoostHeaderPill onOpen={() => setBoostOpen(true)} />
        <button
          type="button"
          onClick={() => setPrefsOpen(true)}
          aria-label="Discovery preferences"
          title="Discovery preferences"
          // TODO(telemetry-parity): switch to UiElement.DISCOVER_PREFERENCES_OPEN once enabled on web.
          data-track-exempt="disabled: pending telemetry web parity enablement for discover.preferences_open"
          className={`${ICON_SECTION.toolbar.pillButton} min-w-10 min-h-10`}
        >
          <SlidersHorizontal className={ICON_SECTION.toolbar.pillIcon} />
        </button>
      </div>
    </div>
  );

  const sharedDialogs = (
    <>
      <BoostDialog open={boostOpen} onClose={() => setBoostOpen(false)} />
      <PendingNoticeDialog
        open={pendingNoticeOpen}
        onClose={() => setPendingNoticeOpen(false)}
        onOpenRequests={() => onOpenRequests?.()}
        onOpenArchives={() => onOpenArchives?.()}
      />
      <MatchPreferencesDialog
        open={prefsOpen}
        onClose={() => setPrefsOpen(false)}
        userId={currentUser?.id ?? userState?.userId}
        onSaved={() => onRetry()}
      />
    </>
  );

  if (!discoveryEligible) {
    return <DiscoverySneakPeek />;
  }

  const search = topics?.length ? <div className="mx-auto flex max-w-lg items-center justify-between gap-2 px-4 text-sm">
    <span className="truncate">{topics.join(' · ')}</span>
    <button type="button" {...trackProps(UiElement.DISCOVER_CATEGORY_SELECT)} onClick={onClearTopics}
      className="min-h-11 shrink-0 text-accent font-medium cursor-pointer">Show all profiles</button>
  </div> : null;

  if (loading) {
    return (
      <div className="h-full flex flex-col bg-bg text-text">
        {headerBar}
        {search}
        {sharedDialogs}
        <div className="flex-1 flex items-center justify-center">
          <LoadingSpinner size="lg" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full flex flex-col bg-bg text-text">
        {headerBar}
        {search}
        {sharedDialogs}
        <div role="alert" className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full text-center space-y-4">
            <h2 className="text-lg font-semibold text-text">Couldn't load discovery</h2>
            <p className="text-sm text-text-secondary">
              {errorMessage(error, DISCOVER_LOAD_FAILED_COPY)}
            </p>
            <button
              onClick={onRetry}
              {...trackProps(UiElement.DISCOVER_RETRY)}
              className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
            >
              Try Again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!currentCandidate) {
    return (
      <div className="h-full flex flex-col bg-bg text-text overflow-y-auto">
        {headerBar}
        <div className="flex-1">
          {search}
          <DiscoveryEmptyState
            chips={selector}
            title={search ? 'No more profiles for this search' : controls ? 'No one fits your current requirements yet' : DISCOVER_EMPTY_COPY.title}
            message={search ? 'Try another interest or return to Discover. Your preferences are unchanged.' : controls ? 'Your preferences stay in place. Check back later or review your choices.' : DISCOVER_EMPTY_COPY.message}
          />
          {controls && !search && <button type="button" className="block mx-auto py-3 text-ig-blue font-semibold text-sm" data-track-exempt="disabled: review preferences" onClick={() => setPrefsOpen(true)}>Review preferences</button>}
        </div>
        {sharedDialogs}
      </div>
    );
  }

  return (
    <div ref={scroller} className="h-full overflow-y-auto bg-bg text-text">
      {headerBar}
      {search}
      <div className={discoveryCardColumn}>
        {selector && <div className="px-4 sm:px-0 pb-3">{selector}</div>}
        <AnimatePresence mode="wait">
          <motion.div
            key={currentCandidate.id}
            inert={swipePending}
            aria-busy={swipePending}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          >
            <DiscoveryCard
              candidate={currentCandidate}
              onPass={handlePass}
              onComment={handleOpenComposer}
              onRose={handleRose}
              rosesRemaining={rosesRemaining}
            />
          </motion.div>
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {activeComposer && (
          <CommentComposer
            key="composer"
            targetName={activeComposer.displayName}
            target={activeComposer.target}
            kind={activeComposer.kind}
            onSubmit={handleSubmitComment}
            onCancel={() => setActiveComposer(null)}
          />
        )}
      </AnimatePresence>

      {sharedDialogs}
      <HookFormingGuardDialog
        prompt={guardPrompt}
        busy={guardBusy}
        onConfirm={() => {
          if (guardBusy || pendingComment === null) return;
          setGuardBusy(true);
          markFirstLikeConfirmedToday(userState?.userId);
          void sendLikeNow(pendingComment).catch(() => undefined).finally(() => {
            setGuardBusy(false);
            setGuardPrompt(null);
            setPendingComment(null);
          });
        }}
        onCancel={() => {
          setGuardPrompt(null);
          setPendingComment(null);
        }}
      />
    </div>
  );
}

export { ALL_CATEGORIES } from './DiscoveryEmptyState';

/** The real Discover screen's empty-state copy. */
export const DISCOVER_EMPTY_COPY = {
  title: 'You’re All Caught Up',
  message: 'Check back soon for new people to meet.',
} as const;

/**
 * Discovery category chips. Categories outside `available` (from the backend, by tier) stay visible
 * with a lock; tapping one explains the upgrade instead of switching.
 */
export function CategorySelector({
  value,
  available,
  onChange,
}: {
  value: DiscoveryCategory;
  available: DiscoveryCategory[];
  onChange: (c: DiscoveryCategory) => void;
}) {
  const [lockedPick, setLockedPick] = useState<DiscoveryCategory | null>(null);
  return (
    <>
      <CategoryChips
        value={value}
        available={available}
        onPick={(option, open) => {
          if (!open) setLockedPick(option);
          else if (option !== value) onChange(option);
        }}
        trackAttrsFor={(option, open) =>
          open
            ? trackProps(UiElement.DISCOVER_CATEGORY_SELECT, { value: option.toLowerCase() })
            : trackProps(UiElement.DISCOVER_UPGRADE_OPEN)
        }
      />
      {lockedPick && (
        <UpgradeDialog
          feature={CATEGORY_LABELS[lockedPick] ?? lockedPick}
          detail="Narrow your deck to one kind of match: people who fit your preferences, Mr. OneHook's picks, or people like the ones you've liked."
          element={UiElement.DISCOVER_UPGRADE_OPEN}
          onClose={() => setLockedPick(null)}
        />
      )}
    </>
  );
}
