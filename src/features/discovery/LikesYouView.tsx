import { useMatching } from '../matching/controls';
/**
 * Likes You & Likes Hub (mirrors iOS `LikesHubViewController` + `LikesYouViewController`):
 *  - Summary strip for held Hook Requests & Unarchive Requests + Received Likes count
 *  - Sort dropdown (`ReceivedLikesSort`: Recent, Oldest, Nearest, Roses first, Verified first, Age)
 *  - Compare mode (select up to 5 likers for side-by-side comparison on Super/Infinity, or Must teaser)
 *  - Tapping a liker opens `LikerProfileDialog` with Hinge-style Like Back flow
 */
import { trackDeckPerformance } from '../../lib/analytics/analytics';
import { observeIntroductions } from '../../api/introduction-outcomes';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { createPortal } from 'react-dom';
import { RoseIcon } from '../../components/ui/RoseIcon';
import {
  Archive,
  Check,
  CheckCircle2,
  Columns3,
  ChevronRight,
  Heart,
  Image as ImageIcon,
  Inbox,
  Info,
  MapPin,
  MessageSquareQuote,
  RefreshCw,
  Sparkles,
  Tag,
  Video,
  Volume2,
} from 'lucide-react';
import { BestFitControls } from './BestFitControls';
import { ReceivedLikesSort } from 'onehook-api-client';
import { usePhotoLightbox } from '../../components/common/PhotoLightbox';
import { refreshUserStateInStore, useReceivedLikes } from '../../hooks/use-api';
import { trackLikesYouView, Screen, UiElement, trackProps } from '../../lib/analytics/analytics';
import { ProfileApi } from '../../api/profile';
import { FALLBACK_PROFILE_IMAGE } from '../../utils/profile-image';
import { MediaImage } from '../../components/common/MediaImage';
import { ModalDialog } from '../../components/common/ModalDialog';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import type { ReceivedLike } from '../../api/rest';
import { useAppStore } from '../../store/app-store';
import { ICON_SECTION } from '../../lib/icon-tokens';
import type { MatchingProfile } from '../../types';
import { useLikesRequestCounts } from './use-likes-request-counts';
import { refreshArchives } from '../../store/archive-store';
import { MembershipCompareModal } from '../profile/MembershipCompareModal';
import { LikesCompareDialog } from './LikesCompareDialog';
import { LikerProfileDialog } from './LikerProfileDialog';
import { errorMessage, isNotFound } from '../../lib/api-errors';

const TYPE_META: Record<
  string,
  { label: string; icon: ComponentType<{ className?: string }> }
> = {
  PHOTO: { label: 'a photo', icon: ImageIcon },
  VIDEO: { label: 'a video', icon: Video },
  VOICE: { label: 'a voice note', icon: Volume2 },
  PROMPT: { label: 'a prompt', icon: MessageSquareQuote },
  FIELD: { label: 'a profile detail', icon: Tag },
  INTEREST: { label: 'an interest', icon: Tag },
  BIO: { label: 'the bio', icon: Sparkles },
};

const LIKES_SORT_OPTIONS: ReadonlyArray<{ value: ReceivedLikesSort; label: string }> = [
  { value: ReceivedLikesSort.BEST_FIT, label: 'Best fit' },
  { value: ReceivedLikesSort.NEWEST, label: 'Most recent' },
  { value: ReceivedLikesSort.OLDEST, label: 'Oldest' },
  { value: ReceivedLikesSort.NEAREST, label: 'Nearest' },
  { value: ReceivedLikesSort.ROSES_FIRST, label: 'Roses first' },
  { value: ReceivedLikesSort.VERIFIED_FIRST, label: 'Verified first' },
  { value: ReceivedLikesSort.AGE_YOUNGEST, label: 'Youngest' },
  { value: ReceivedLikesSort.AGE_OLDEST, label: 'Eldest' },
];

interface LikerEntry {
  unavailable?: boolean;
  profile: MatchingProfile | null;
  displayName?: string;
  photo?: string;
}

function timeAgo(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return new Date(then).toLocaleDateString();
}

function sortLikesList(
  likes: readonly ReceivedLike[],
  sort: ReceivedLikesSort,
  profiles: Record<string, LikerEntry>
): ReceivedLike[] {
  const list = [...likes];
  if (sort === ReceivedLikesSort.BEST_FIT) return list;
  const ts = (l: ReceivedLike) => {
    const t = Date.parse(l.createdAt);
    return Number.isNaN(t) ? 0 : t;
  };
  list.sort((a, b) => {
    switch (sort) {
      case ReceivedLikesSort.OLDEST:
        return ts(a) - ts(b);
      case ReceivedLikesSort.NEAREST: {
        const da = a.distanceKm;
        const db = b.distanceKm;
        if (da == null && db == null) return ts(b) - ts(a);
        if (da == null) return 1;
        if (db == null) return -1;
        return da - db;
      }
      case ReceivedLikesSort.ROSES_FIRST: {
        const ra = a.likeKind === 'ROSE' ? 0 : 1;
        const rb = b.likeKind === 'ROSE' ? 0 : 1;
        return ra !== rb ? ra - rb : ts(b) - ts(a);
      }
      case ReceivedLikesSort.VERIFIED_FIRST: {
        const va = profiles[a.fromUserId]?.profile?.verified ? 0 : 1;
        const vb = profiles[b.fromUserId]?.profile?.verified ? 0 : 1;
        return va !== vb ? va - vb : ts(b) - ts(a);
      }
      case ReceivedLikesSort.AGE_YOUNGEST: {
        const aa = profiles[a.fromUserId]?.profile?.age;
        const ab = profiles[b.fromUserId]?.profile?.age;
        if (aa == null && ab == null) return ts(b) - ts(a);
        if (aa == null) return 1;
        if (ab == null) return -1;
        return aa - ab;
      }
      case ReceivedLikesSort.AGE_OLDEST: {
        const aa = profiles[a.fromUserId]?.profile?.age;
        const ab = profiles[b.fromUserId]?.profile?.age;
        if (aa == null && ab == null) return ts(b) - ts(a);
        if (aa == null) return 1;
        if (ab == null) return -1;
        return ab - aa;
      }
      default:
        return ts(b) - ts(a);
    }
  });
  return list;
}

function LikeRow({
  like,
  entry,
  index,
  compareMode,
  selectedForCompare,
  onToggleCompare,
  onOpenProfile,
  onPhoto,
}: {
  key?: string;
  like: ReceivedLike;
  entry?: LikerEntry;
  index?: number;
  compareMode: boolean;
  selectedForCompare: boolean;
  onToggleCompare: () => void;
  onOpenProfile: () => void;
  onPhoto?: () => void;
}) {
  const meta = (like.likeTargetType && TYPE_META[like.likeTargetType]) || {
    label: 'your profile',
    icon: Heart,
  };
  const name = entry?.displayName || like.fromUserId;
  const age = entry?.profile?.age;
  const isVerified = Boolean(entry?.profile?.verified);
  const isRose = like.likeKind === 'ROSE';

  const liker = usePhotoLightbox({
    photos: entry?.photo ? [entry.photo] : [],
    ownerName: name,
    trackContext: Screen.LIKES_YOU,
    viewedUserId: like.fromUserId,
  });
  const likedOwn = usePhotoLightbox({
    photos: like.likeTargetType === 'PHOTO' && like.likeTargetRef ? [like.likeTargetRef] : [],
    ownerName: 'Your photo',
  });
  const isMediaTarget =
    like.likeTargetType === 'PHOTO' || like.likeTargetType === 'VIDEO';

  const [field, choice] = (like.likeTargetRef ?? '').split(':');
  const typeLabel = like.likeTargetType === 'FIELD' && field
    ? 'your ' + field.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
      + (choice ? ' · ' + choice.replaceAll('_', ' ').toLowerCase() : '')
    : meta.label.replace(/^(a |an |the )/, 'your ');

  return (
    <div
      className={`flex items-center gap-3 px-4 py-3 hover:bg-surface-hover transition-colors select-none ${
        isRose ? 'bg-rose-500/5 border-l-2 border-l-rose-500' : ''
      }`}
    >
      {compareMode && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selectedForCompare}
          aria-label={`Select ${name} to compare`}
          onClick={onToggleCompare}
          // TODO(telemetry-parity): switch to UiElement.LIKES_YOU_COMPARE_SELECT once enabled on web.
          data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.compare_select"
          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 cursor-pointer ${
            selectedForCompare ? 'bg-accent border-accent text-bg' : 'border-border bg-surface'
          }`}
        >
          {selectedForCompare && <Check className={ICON_SECTION.section.actionIcon} />}
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          if (entry?.photo) liker.open(0);
          else onOpenProfile();
        }}
        aria-label={`View ${name}'s photo full screen`}
        data-track-exempt="duplicate: opening profile uses likes_you.profile_open on the row action"
        className="w-12 h-12 shrink-0 rounded-full overflow-hidden bg-surface border border-border cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <MediaImage
          src={entry?.photo}
          onLoad={event => {
            if (entry?.photo && event.currentTarget.getAttribute('src') !== FALLBACK_PROFILE_IMAGE) onPhoto?.();
          }}
          alt={name}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover"
        />
      </button>
      {liker.lightbox}
      {likedOwn.lightbox}

      <button
        type="button"
        onClick={() => (compareMode ? onToggleCompare() : onOpenProfile())}
        {...trackProps(UiElement.LIKES_YOU_PROFILE_OPEN, {
          ...(index !== undefined ? { index } : {}),
          targetId: like.fromUserId,
        })}
        className="flex-1 min-w-0 text-left cursor-pointer"
      >
        <p className="text-sm text-text leading-snug flex items-center gap-1 flex-wrap">
          <span className="font-semibold text-text max-w-full break-words">
            {name}
            {age ? `, ${age}` : ''}
          </span>
          {isVerified && <CheckCircle2 className={`${ICON_SECTION.section.actionIcon} text-ig-blue shrink-0`} />}
          {isRose && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full bg-rose-500/15 text-rose-500 text-[10px] font-bold">
              <RoseIcon className={ICON_SECTION.section.badgeIcon} /> Rose
            </span>
          )}
          <span className="text-text-secondary">
            {isRose ? 'sent a rose on' : 'liked'} {typeLabel}.
          </span>
          {like.distanceKm != null && (
            <span className="inline-flex items-center gap-0.5 text-text-muted text-xs">
              <MapPin className={ICON_SECTION.section.badgeIcon} /> {like.distanceKm} km
            </span>
          )}
          <span className="text-text-muted text-xs font-normal">{timeAgo(like.createdAt)}</span>
        </p>
        {like.introductionReason && <p className="text-sm text-text-secondary mt-1">{like.introductionReason}</p>}
        {like.comment && (
          <p className="text-sm text-text truncate mt-0.5 opacity-90">&ldquo;{like.comment}&rdquo;</p>
        )}
      </button>

      {isMediaTarget && like.likeTargetRef && (
        <button
          type="button"
          onClick={() => {
            if (like.likeTargetType === 'PHOTO') likedOwn.open(0);
            else onOpenProfile();
          }}
          aria-label={like.likeTargetType === 'PHOTO' ? 'View your liked photo full screen' : `Inspect ${name}`}
          {...(like.likeTargetType === 'PHOTO'
            ? trackProps(UiElement.LIKES_YOU_LIKED_ITEM_OPEN, index !== undefined ? { index } : {})
            : { 'data-track-exempt': 'duplicate: opens liker profile sheet' })}
          className="shrink-0 ml-1 w-11 h-11 rounded-lg overflow-hidden border border-border cursor-pointer"
        >
          <MediaImage
            src={like.likeTargetRef}
            alt="Liked media"
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
          />
        </button>
      )}
    </div>
  );
}

const requestHelp = {
  hook: {
    label: 'Hook requests',
    Icon: Inbox,
    intro: 'Someone who knows your OneHook username can invite you to a private chat without matching in Discover. You can accept or decline. If you accept, you become each other’s only active connection.',
    choice: 'You can have one outgoing hook request at a time. When you see “1/1 sent”, you can withdraw that request or replace it with a new one. Delivery stays private.',
  },
  resume: {
    label: 'Resume requests',
    Icon: Archive,
    intro: 'Only the person who archived a chat can ask to reopen it. The conversation resumes if the other person accepts.',
    choice: 'You can send one resume request at a time. OneHook reserves your connection for that person while you wait. You can withdraw the request.',
  },
} as const;

function LikesSummary({ count, requests, onOpenRequests, onOpenArchives }: {
  requests: ReturnType<typeof useLikesRequestCounts>;
  count: number | null;
  onOpenRequests?: () => void;
  onOpenArchives?: () => void;
}) {
  const { hooks, sentHooks, incoming, outgoing } = requests;
  const [help, setHelp] = useState<keyof typeof requestHelp | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const closeHelp = () => setHelp(null);
  useEffect(() => {
    if (!help) trigger.current?.focus({ preventScroll: true });
  }, [help]);

  const tile = 'flex min-w-0 flex-col items-start rounded-2xl border border-border bg-surface p-2.5 text-left max-[352px]:p-2 min-[400px]:p-3 sm:p-4';
  const number = 'mt-2 text-2xl font-bold leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere]';
  const title = 'mt-0.5 text-xs font-semibold leading-4 max-[352px]:text-[11px] sm:text-sm';
  const detail = 'text-[11px] leading-4 text-text-secondary sm:text-xs';
  const tiles = [
    {
      kind: 'hook', total: hooks, open: onOpenRequests,
      received: hooks, sent: sentHooks,
    },
    {
      kind: 'resume', total: incoming + outgoing, open: onOpenArchives,
      received: incoming, sent: outgoing,
    },
  ] as const;

  return (
    <div className="grid grid-cols-3 gap-1.5 px-2 min-[360px]:gap-2 min-[360px]:px-3 sm:gap-3 sm:px-4">
      <div className={tile}>
        <Heart className="size-4 text-rose-600 dark:text-rose-400" aria-hidden />
        <span className={number}>{count ?? '—'}</span>
        <h1 className={title}>Likes</h1>
        <span className={`mt-auto pt-2 ${detail}`}>{count == null ? 'Unavailable' : count === 0 ? 'None yet' : count === 1 ? '1 person' : `${count} people`}</span>
      </div>
      {tiles.map(({ kind, total, open, received, sent }) => {
        const { label, Icon } = requestHelp[kind];
        const description = `${label}, ${received} received, ${sent} of 1 sent${kind === 'resume' ? '. Open archived chats' : ''}`;
        return (
          <div key={kind} className={`${tile} relative isolate`}>
            <div className="flex w-full items-center justify-between">
              <Icon className="size-4" aria-hidden />
              <ChevronRight className="size-4 text-text-secondary" aria-hidden />
            </div>
            <span className={number} aria-hidden>{total}</span>
            {/* The inbox target covers the tile except for the raised help button. */}
            <button type="button" onClick={open} disabled={!open} aria-label={description}
              data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.request_open"
              className={`${title} w-full text-left text-balance after:absolute after:inset-0 after:rounded-2xl enabled:cursor-pointer enabled:hover:after:bg-text/5 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent`}>
              {label}
            </button>
            <div className={`mt-auto flex w-full items-end pt-2 ${detail}`}>
              <span className="min-w-0 flex-1 max-[320px]:tracking-tight" aria-hidden>
                <span className="block truncate">{received} received</span>
                <span className="block truncate tabular-nums">{sent}/1 sent</span>
              </span>
              <button type="button" aria-label={`About ${label.toLowerCase()}`} aria-haspopup="dialog"
                onClick={event => { trigger.current = event.currentTarget; setHelp(kind); }}
                data-track-exempt="disabled: no web telemetry event for request explanations"
                className="relative z-10 -my-2 -mr-2 grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-text-secondary hover:bg-surface-hover hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-accent">
                <Info className="size-4 stroke-[1.75]" aria-hidden />
              </button>
            </div>
          </div>
        );
      })}
      {help && (
        <ModalDialog open onClose={closeHelp} labelledBy="request-help-title" className="max-w-sm">
          <div className="overflow-y-auto overscroll-contain p-5 sm:p-6">
            <h2 id="request-help-title" className="flex items-center gap-3 text-xl font-semibold tracking-tight">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-hover">
                {help === 'hook' ? <Inbox className="size-5" aria-hidden /> : <Archive className="size-5" aria-hidden />}
              </span>
              {requestHelp[help].label}
            </h2>
            <p className="mt-4 text-[15px] leading-relaxed">{requestHelp[help].intro}</p>
            <p className="mt-3 text-sm leading-relaxed text-text-secondary">{requestHelp[help].choice}</p>
            <button type="button" onClick={closeHelp} {...trackProps(UiElement.SHARED_ALERT_DISMISS, { action: 'dismiss' })}
              className="mt-5 min-h-11 w-full cursor-pointer rounded-xl bg-accent text-sm font-semibold text-bg hover:opacity-90">
              Got it
            </button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}

export function LikesYouView({
  onOpenRequests,
  onOpenArchives,
  onMatched,
}: {
  onOpenRequests?: () => void;
  onOpenArchives?: () => void;
  onMatched?: (matchId?: string) => Promise<void> | void;
} = {}) {
  const [sort, setSort] = useState<ReceivedLikesSort>(ReceivedLikesSort.NEWEST);
  const { likes, sample, count, readyUntil, windowGoal, loading, error, refresh, hasMore, loadMore, loadingMore } = useReceivedLikes(true, sort);
  const automatic = Boolean(useMatching().controls);
  const [profiles, setProfiles] = useState<Record<string, LikerEntry>>({});
  const sortedLikes = useMemo(
    () => sortLikesList(likes.filter((like) => !profiles[like.fromUserId]?.unavailable), sort, profiles),
    [likes, sort, profiles]
  );
  const focused = sort === ReceivedLikesSort.BEST_FIT;
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const viewed = useRef(new Set<string>());
  useEffect(() => { viewed.current.clear(); }, [readyUntil, sort]);
  useEffect(() => {
    if (!focused || (!automatic && !readyUntil) || !list.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.intersectionRatio < 0.5 || document.hidden) continue;
        const position = Number((entry.target as HTMLElement).dataset.rank);
        const key = sortedLikes[position - 1]?.introductionKey;
        if (!key || viewed.current.has(key)) continue;
        viewed.current.add(key);
        observeIntroductions('VISIBLE', position);
      }
    }, { threshold: 0.5 });
    list.current.querySelectorAll('[data-rank]').forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [automatic, focused, readyUntil, sortedLikes, expanded, loading]);
  const userState = useAppStore((s) => s.userState);
  const tier = userState?.subscriptionTier;
  const requests = useLikesRequestCounts();
  const [refreshingRequests, setRefreshingRequests] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState('');
  const refreshing = loading || refreshingRequests;
  const refreshInbox = async () => {
    if (refreshing) return;
    setRefreshingRequests(true);
    setRefreshWarning('');
    // Reload the sorted Likes feed and badge. Invalidate both directions of the
    // Hook inbox too. Its rows load when open, while State supplies the full counts.
    window.dispatchEvent(new CustomEvent('onehook:likes-updated'));
    useAppStore.getState().bumpRequests();
    try {
      const [state, archives] = await Promise.all([refreshUserStateInStore(), refreshArchives()]);
      if (!state || !archives) {
        setRefreshWarning(!state ? 'Request counts may be out of date. Refresh again.'
          : 'Couldn’t refresh archived chats. Refresh again.');
      }
    } finally {
      setRefreshingRequests(false);
    }
  };
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [plansOpen, setPlansOpen] = useState(false);
  const [inspectedUserId, setInspectedUserId] = useState<string | null>(null);

  const [portalNode, setPortalNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPortalNode(document.getElementById('topbar-center-slot'));
  }, []);

  useEffect(() => {
    if (!loading && !focused && !error) trackLikesYouView({ count });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  useEffect(() => {
    if (loading) { setProfiles(previous => Object.keys(previous).length ? {} : previous); return; }
    let active = true;
    const ids = [...new Set<string>(likes.map(like => like.fromUserId).filter(Boolean))];
    // Preserve server order. The first profile can render without waiting for the slowest
    // request on a 20-person page. Superseded loads cannot populate the next screen.
    let next = 0;
    const drain = async () => {
      while (active && next < ids.length) {
        const id = ids[next++];
        if (profiles[id]?.profile) continue;
        let entry: LikerEntry;
        try {
          const profile = await ProfileApi.getMatching(id);
          if (!profile || profile.userId !== id) throw new Error('Profile unavailable');
          entry = { profile, displayName: profile.displayName, photo: profile.pictures?.[0] };
        } catch (error) {
          entry = { profile: null, unavailable: isNotFound(error) };
        }
        if (active) {
          if (entry.unavailable) {
            setCompareIds((prev) => prev.filter((cid) => cid !== id));
            setInspectedUserId((cur) => (cur === id ? null : cur));
          }
          setProfiles((previous) => ({ ...previous, [id]: entry }));
        }
      }
    };
    for (let i = 0; i < Math.min(4, ids.length); ++i) void drain();
    return () => { active = false; };
    // Take the profile snapshot once when the page changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [likes, loading]);

  const reported = useRef<typeof sample>(undefined);
  const imageReported = useRef<typeof sample>(undefined);
  const page = sample ? likes.slice(sample.offset) : [];
  const firstUsable = page.find(l => profiles[l.fromUserId]?.profile);
  const hasCard = !!firstUsable;
  const pendingProfiles = !error && !hasCard && page.some(l => !profiles[l.fromUserId]);
  const result = error ? 'ERROR' : !page.length ? 'EMPTY' : hasCard ? 'CARD' : 'ERROR';
  const onPhoto = (like: ReceivedLike) => {
    if (!sample || like !== firstUsable || loading || document.hidden || imageReported.current === sample) return;
    imageReported.current = sample;
    const elapsed = Math.round(performance.now() - sample.start);
    if (elapsed <= 120_000) trackDeckPerformance(focused ? 'BEST_FIT' : 'LIKES', 'IMAGE',
      Math.round(sample.end - sample.start), elapsed, { more: sample.more });
  };
  useEffect(() => {
    if (!sample || reported.current === sample || loading || document.hidden || pendingProfiles) return;
    const ready = performance.now();
    const frame = requestAnimationFrame(() => {
      if (document.hidden || reported.current === sample) return;
      reported.current = sample;
      const elapsed = Math.round(performance.now() - sample.start);
      if (elapsed > 120_000) return;
      trackDeckPerformance(focused ? 'BEST_FIT' : 'LIKES', result,
        Math.round(sample.end - sample.start), elapsed, {
          more: sample.more,
          ...(hasCard ? { profileMs: Math.max(0, Math.round(ready - sample.end)) } : {}),
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [sample, loading, pendingProfiles, hasCard, result, focused]);

  const toggleCompareId = (userId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(userId)) return prev.filter((id) => id !== userId);
      if (prev.length >= 5) return prev;
      return [...prev, userId];
    });
  };

  const inspectedLike = useMemo(
    () => (inspectedUserId ? sortedLikes.find((l) => l.fromUserId === inspectedUserId) ?? null : null),
    [inspectedUserId, sortedLikes]
  );

  const compareEntries = useMemo(
    () =>
      compareIds
        .map((id) => {
          const like = sortedLikes.find((l) => l.fromUserId === id);
          if (!like) return null;
          return { like, profile: profiles[id]?.profile ?? null };
        })
        .filter((x): x is { like: ReceivedLike; profile: MatchingProfile | null } => Boolean(x)),
    [compareIds, sortedLikes, profiles]
  );

  // Keep a reordered selection through a refresh, but never retain a departed profile.
  useEffect(() => {
    if (loading || error) return;
    const available = new Set(sortedLikes.map(like => like.fromUserId));
    setCompareIds(ids => ids.every(id => available.has(id)) ? ids : ids.filter(id => available.has(id)));
    if (available.size < 2) {
      setCompareMode(false);
      setCompareOpen(false);
    }
  }, [loading, error, sortedLikes]);

  const summary = (
    <>
      {portalNode &&
        createPortal(
          <button
            type="button"
            onClick={refreshInbox}
            disabled={refreshing}
            aria-busy={refreshing}
            title="Refresh likes and requests"
            aria-label="Refresh likes and requests"
            {...trackProps(UiElement.LIKES_YOU_REFRESH)}
            className="min-h-11 min-w-11 inline-flex items-center justify-center gap-2 rounded-xl text-text hover:bg-surface-hover transition-colors cursor-pointer text-sm font-semibold sm:px-3"
          >
            <RefreshCw className={`${ICON_SECTION.header.icon} ${refreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden />
            <span className="hidden sm:inline">Refresh</span>
          </button>,
          portalNode
        )}
      <LikesSummary requests={requests} count={loading || error ? null : Math.max(count, sortedLikes.length)}
        onOpenRequests={onOpenRequests} onOpenArchives={onOpenArchives} />
      {refreshWarning && <p role="status" className="px-4 pt-2 text-sm text-text-secondary">{refreshWarning}</p>}
    </>
  );

  if (loading && likes.length === 0) {
    return (
      <div className="h-full overflow-y-auto bg-bg text-text">
        <div className="mx-auto max-w-[600px] py-4">{summary}</div>
        <div className="flex justify-center p-6"><LoadingSpinner size="lg" /></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full overflow-y-auto bg-bg text-text">
        <div className="mx-auto max-w-[600px] py-4">{summary}</div>
        <div className="mx-auto max-w-sm w-full text-center space-y-4 p-6">
          <h2 className="text-lg font-semibold text-text">Likes Unavailable</h2>
          <p className="text-sm text-text-secondary">
            {focused && error.status === 400
              ? 'Best fit is not available here yet.'
              : errorMessage(error, 'Could not load your likes. Please try again.')}
          </p>
          {focused && (
            <button
              type="button"
              onClick={() => setSort(ReceivedLikesSort.NEWEST)}
              {...trackProps(UiElement.LIKES_YOU_SORT_SELECT)}
              className="w-full py-3 border border-border rounded-lg"
            >
              Return to Most recent
            </button>
          )}
          <button
            onClick={refreshInbox}
            disabled={refreshing}
            {...trackProps(UiElement.LIKES_YOU_RETRY)}
            className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfThisWeek = startOfToday - 7 * 24 * 60 * 60 * 1000;

  const isCustomSort = sort !== ReceivedLikesSort.NEWEST;
  const today: ReceivedLike[] = [];
  const thisWeek: ReceivedLike[] = [];
  const earlier: ReceivedLike[] = [];

  if (!isCustomSort) {
    sortedLikes.forEach((like) => {
      const time = Date.parse(like.createdAt);
      if (Number.isNaN(time)) {
        earlier.push(like);
      } else if (time >= startOfToday) {
        today.push(like);
      } else if (time >= startOfThisWeek) {
        thisWeek.push(like);
      } else {
        earlier.push(like);
      }
    });
  }

  const renderSection = (title: string, items: ReceivedLike[]) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-4">
        <h3 className="px-4 py-2 text-sm font-bold text-text">{title}</h3>
        <div className="divide-y divide-border/40">
          {items.map((like, i) => (
            <LikeRow
              key={`${like.fromUserId}-${like.createdAt}-${i}`}
              like={like}
              entry={profiles[like.fromUserId]}
              onPhoto={() => onPhoto(like)}
              index={i}
              compareMode={compareMode}
              selectedForCompare={compareIds.includes(like.fromUserId)}
              onToggleCompare={() => toggleCompareId(like.fromUserId)}
              onOpenProfile={() => setInspectedUserId(like.fromUserId)}
            />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="h-full bg-bg text-text overflow-y-auto">
      <div className="max-w-[600px] mx-auto py-4 space-y-4">
        {summary}
        {/* Controls bar: Sort + Compare + inline refresh without a header */}
        <div className="px-4 flex items-center justify-between gap-2 flex-wrap">
          <label className="inline-flex items-center gap-2 text-xs text-text-secondary">
            <span>Sort</span>
            <select
              value={sort}
              onChange={(e) => {
                setExpanded(false);
                setCompareIds([]);
                setCompareMode(false);
                setInspectedUserId(null);
                setSort(e.target.value as ReceivedLikesSort);
              }}
              aria-label="Sort likes"
              {...trackProps(UiElement.LIKES_YOU_SORT_SELECT)}
              className="px-2.5 min-h-10 rounded-lg border border-border bg-surface text-xs text-text font-medium focus:border-accent cursor-pointer"
            >
              {LIKES_SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-center gap-2">
            {sortedLikes.length >= 2 && (
              <button
                type="button"
                onClick={() => {
                  setCompareMode((v) => !v);
                  setCompareIds([]);
                }}
                // TODO(telemetry-parity): switch to UiElement.LIKES_YOU_COMPARE_MODE once enabled on web.
                data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.compare_mode"
                className={`min-h-10 inline-flex items-center gap-1.5 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                  compareMode ? 'bg-accent text-bg border-accent' : 'bg-surface border-border text-text'
                }`}
              >
                <Columns3 className={ICON_SECTION.toolbar.pillIcon} />
                {compareMode ? 'Done comparing' : 'Compare'}
              </button>
            )}
            {!portalNode && (
              <button
                type="button"
                onClick={refreshInbox}
                disabled={refreshing}
                aria-busy={refreshing}
                aria-label="Refresh likes and requests"
                {...trackProps(UiElement.LIKES_YOU_REFRESH)}
                className="w-8 h-8 flex items-center justify-center rounded-lg border border-border bg-surface hover:bg-surface-hover text-text cursor-pointer"
              >
                <RefreshCw className={`${ICON_SECTION.toolbar.pillIcon} ${refreshing ? 'motion-safe:animate-spin' : ''}`} />
              </button>
            )}
          </div>
        </div>

        {compareMode && (
          <div className="sticky top-0 z-10 mx-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-card p-2.5 text-xs shadow-sm">
            <span className="text-text-secondary">
              {compareIds.length} of 5 selected
            </span>
            <button
              type="button"
              disabled={compareIds.length < 2}
              onClick={() => setCompareOpen(true)}
              // TODO(telemetry-parity): switch to UiElement.LIKES_YOU_COMPARE_OPEN once enabled on web.
              data-track-exempt="disabled: pending telemetry web parity enablement for likes_you.compare_open"
              className="min-h-10 shrink-0 whitespace-nowrap px-3 py-1.5 rounded-lg bg-accent text-bg font-semibold disabled:opacity-40 cursor-pointer"
            >
              Compare ({compareIds.length})
            </button>
          </div>
        )}

        {focused && automatic && <p className="text-sm text-text-secondary my-4">Best fit ranks eligible likes using your saved preferences and recent matching activity.</p>}
        {focused && !automatic && <BestFitControls windowGoal={windowGoal} readyUntil={readyUntil} refresh={refresh} />}
        {focused && !automatic && !readyUntil ? null : sortedLikes.length === 0 ? (
          <div className="py-16 text-center px-4">
            <div className="w-14 h-14 rounded-full border-2 border-border flex items-center justify-center mx-auto mb-3 text-text-muted">
              <Heart className="w-7 h-7" />
            </div>
            <h3 className="text-sm font-semibold text-text mb-1">
              {focused ? 'No current introductions yet' : requests.total > 0 ? 'Your requests are above' : 'Activity On Your Profile'}
            </h3>
            <p className="text-text-secondary text-xs max-w-xs mx-auto">
              {focused ? 'Check back later or switch to Most recent to see your other likes.' : 'When someone likes or comments on your profile, you’ll see it here.'}
            </p>
          </div>
        ) : isCustomSort ? (
          <div ref={list} className="divide-y divide-border/40 pb-8">
            {(focused && !expanded ? sortedLikes.slice(0, 3) : sortedLikes).map((like, i) => (
              <div key={`${like.fromUserId}-${like.createdAt}-${i}`} data-rank={focused ? i + 1 : undefined}>
              <LikeRow
                like={like}
                entry={profiles[like.fromUserId]}
                onPhoto={() => onPhoto(like)}
                index={i}
                compareMode={compareMode}
                selectedForCompare={compareIds.includes(like.fromUserId)}
                onToggleCompare={() => toggleCompareId(like.fromUserId)}
                onOpenProfile={() => setInspectedUserId(like.fromUserId)}
              />
              </div>
            ))}
            {focused && !expanded && !hasMore && sortedLikes.length > 3 && (
              <button type="button" className="w-full text-center py-3 font-semibold text-sm"
                data-track-exempt="disabled: no web telemetry event for this control, viewing a private introduction list"
                onClick={() => { observeIntroductions('EXPANDED'); setExpanded(true); }}
              >
                See all {sortedLikes.length} introductions
              </button>
            )}
          </div>
        ) : (
          <div className="pb-8">
            {renderSection('Today', today)}
            {renderSection('This Week', thisWeek)}
            {renderSection('Earlier', earlier)}
          </div>
        )}
        {hasMore && (!focused || automatic || readyUntil) && (
          <button type="button" disabled={loadingMore}
            className="w-full text-center py-3 font-semibold text-sm disabled:opacity-50"
            data-track-exempt="disabled: no web telemetry event for this control, viewing a private introduction list"
            onClick={() => {
              if (focused && !expanded) {
                observeIntroductions('EXPANDED');
                setExpanded(true);
              }
              void loadMore();
            }}>
            {loadingMore ? 'Loading…' : focused ? 'See more introductions' : 'See more likes'}
          </button>
        )}
      </div>

      <LikerProfileDialog
        open={Boolean(inspectedLike)}
        onClose={() => setInspectedUserId(null)}
        like={inspectedLike}
        initialProfile={inspectedLike ? profiles[inspectedLike.fromUserId]?.profile : undefined}
        onMatched={onMatched}
        onActed={(uid) => {
          setCompareIds((prev) => prev.filter((x) => x !== uid));
          refresh();
        }}
      />

      <LikesCompareDialog
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        entries={compareEntries}
        tier={tier}
        onRemove={(uid) => {
          setCompareIds((prev) => prev.filter((id) => id !== uid));
          if (compareEntries.length <= 2) setCompareOpen(false);
        }}
        onReorder={(ids) => setCompareIds(prev =>
          ids.length === prev.length && prev.every(id => ids.includes(id)) ? ids : prev
        )}
        onInspect={(uid) => setInspectedUserId(uid)}
        onUpgrade={() => setPlansOpen(true)}
      />
      {plansOpen && <MembershipCompareModal open onClose={() => setPlansOpen(false)} />}
    </div>
  );
}
