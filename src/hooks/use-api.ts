import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { deckTiming, type DeckTiming } from '../features/discovery/deck-timing';
import { discoveryDistanceLabel } from '../features/discovery/discovery-distance';
import { ApiError } from '../lib/api-client';
import { useAppStore } from '../store/app-store';
import {
  ChatMessageView,
  DiscoveryCandidate,
  UserPreferences,
  UserProfile,
  UserStateSnapshot,
  type Hook,
  type HookRequestItem,
} from '../types';
import type { DiscoverResponse } from 'onehook-api-client';
import { MessageStatus } from 'onehook-api-client/graphql';
import { PreferencesApi } from '../api/preferences';
import { StateApi } from '../api/state';
import type { IncomingRequestPage } from '../lib/view-pass';
import { ProfileApi } from '../api/profile';
import { MatchingApi, type DiscoveryCategory } from '../api/matching';
import { ChatSettingsApi, type ChatSettings, type ReceivedLike } from '../api/rest';
import type { ReceivedLikesSort } from 'onehook-api-client';
import { ChatMessagingApi, type PresenceUpdate, type SendMessageOptions } from '../api/chat';
import { chatReceipts } from '../api/chat-receipts';
import { advanceStatus, applyReceipt } from '../lib/chat-receipts';
import { toPartnerProfile, toUserProfile, type PartnerProfile } from '../lib/profile-model';
import { dropHookPartners } from '../lib/app-mode';
import { errorCode, errorMessage, errorStatus } from '../lib/api-errors';
import { ChatEncryptionManager } from '../lib/chat-encryption';
import { isUndecryptableMessageError } from '../lib/chat-wire-v2';
import { inboundMessageView, openInboundMessage } from '../lib/chat-inbound';
import { sha256Base64Url } from '../lib/message-franking';
import {
  normalizeReactionSet,
  parseReactionsMap,
  recordReactionUsage,
} from '../lib/chat-reactions';
import { recordSentDisappearingSeconds } from '../lib/chat-timeline';
import {
  AttachmentObjectUrlCache,
  putCiphertext,
  type ProgressCallback,
} from '../lib/attachment-transport';
import {
  assertCiphertextWithinLimit,
  encodeKeyMaterial,
  encryptAttachment,
  frameAttachment,
  type AttachmentEnvelope,
  type AttachmentKind,
} from '../lib/chat-attachments';
import { ChatApi } from '../api/chat';
import type { ChatMessageExtended } from '../api/chat';
import { collectWindowPages } from '../features/moderation/report/window-loader';
import { evidenceSourceMessage, type SourceMessage } from '../features/moderation/report/window-selection';
import {
  Coordinates,
  isValidCoordinate,
  resolveFallbackCoordinates,
} from '../utils/location';

export function useAsync<T>(fn: () => Promise<T>, dependencies: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const result = await fn();
      setData(result);
    } catch (err) {
      console.error('useAsync error:', err);
      setError(err as ApiError);
    } finally {
      setLoading(false);
    }
  }, dependencies);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  return { data, loading, error, refetch: fetchData };
}

/**
 * The signed-in member's own profiles (`GET /profile`: chat + matching when one exists), merged into
 * the UI's {@link UserProfile} and published to the store. A 404 means no profile exists yet, which
 * only happens before onboarding.
 */
export function useProfile() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const sequence = useRef(0);
  const refetch = useCallback(async () => {
    const request = ++sequence.current;
    const start = useAppStore.getState().currentUser;
    setError(null);
    try {
      const fresh = toUserProfile(await ProfileApi.getMine());
      // A concurrent save, review or account switch supersedes this read.
      if (sequence.current !== request || useAppStore.getState().currentUser !== start) return;
      if (start) {
        if (start.id !== fresh.id) return;
        const [draft, version] = start.editToken?.split('@') ?? [];
        const [incoming, revision] = fresh.editToken?.split('@') ?? [];
        if (draft && draft === incoming && Number(revision) < Number(version)) return;
      }
      setProfile(fresh);
      useAppStore.getState().setCurrentUser(fresh);
    } catch (err) {
      if (sequence.current === request) setError(err as ApiError);
    } finally {
      if (sequence.current === request) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refetch();
    return () => { ++sequence.current; };
  }, [refetch]);

  // Refresh in place. Switching back to the initial spinner destroys unsaved editor state.
  return { profile, loading, error, refetch };
}

async function callerId(currentUserId?: string): Promise<string> {
  if (currentUserId) return currentUserId;
  const { fetchAuthSession } = await import('aws-amplify/auth');
  const session = await fetchAuthSession();
  return (
    (session.tokens?.idToken?.payload?.sub as string) ||
    (session.tokens?.accessToken?.payload?.sub as string) ||
    'me'
  );
}

/**
 * Fetches the authoritative user state (`GET /state/{userId}`) and publishes it to the store.
 *
 * <p>This is the single place the UI learns the subscription tier, the hooks (with their partners and
 * suspension), capacity, the downgrade selection and the matching mode. The response also carries the
 * chat view pass for every hook partner, which {@link StateApi.getUserState} remembers.</p>
 */
export function useUserState() {
  const { currentUser, setUserState } = useAppStore();

  const { data, loading, error, refetch } = useAsync<UserStateSnapshot>(
    async () => StateApi.getUserState(await callerId(currentUser?.id)),
    [currentUser?.id]
  );

  useEffect(() => {
    if (data) setUserState(data);
  }, [data, setUserState]);

  return { userState: data, loading, error, refetch };
}

/**
 * Refetches the state outside React (view-pass refresh, notifications) and publishes it. Resolves
 * with false on failure so manual refreshes can flag stale counts without rejecting background work.
 */
export async function refreshUserStateInStore(): Promise<boolean> {
  const store = useAppStore.getState();
  try {
    const id = await callerId(store.currentUser?.id ?? store.userState?.userId);
    store.setUserState(await StateApi.getUserState(id));
    return true;
  } catch (err) {
    console.warn('Could not refresh state:', err);
    return false;
  }
}

/**
 * Hides (or shows again) the Matching tab: the shell changes at once (optimistic), then the server's
 * answer, which is authoritative for the flag, is applied. On failure the flag is put back and the
 * error rethrown so the caller can say so.
 *
 * The flag is not re-read with GET /state afterwards: the installed `onehook-api-client` does not
 * deserialise `matchingTabHidden` yet, so that read would put the tab back.
 */
export async function setMatchingTabHiddenInStore(hidden: boolean): Promise<void> {
  const patch = (value: boolean) => {
    const { userState, setUserState } = useAppStore.getState();
    if (userState) setUserState({ ...userState, matchingTabHidden: value });
  };
  const before = Boolean(useAppStore.getState().userState?.matchingTabHidden);
  patch(hidden);
  try {
    patch(await StateApi.setMatchingTabHidden(hidden));
  } catch (err) {
    patch(before);
    throw err;
  }
}

function toDiscoveryCandidate(
  candidate: DiscoverResponse['candidates'][number]
): DiscoveryCandidate {
  const id = candidate.userId;
  return {
    id,
    userId: id,
    name: id,
    location: discoveryDistanceLabel(candidate.distanceKm),
    bio:
      candidate.score != null
        ? `${Math.round(candidate.score * 100)}% match based on your shared lifestyle & passions.`
        : '',
    distance: candidate.distanceKm,
    distanceKm: candidate.distanceKm,
    score: candidate.score,
    photos: [],
    ...finderOf(candidate),
  };
}

/** The match-finder attribution the backend puts on every card; survives profile hydration. */
function finderOf(candidate: DiscoverResponse['candidates'][number]) {
  return {
    matchFinder: candidate.matchFinder,
    matchFinderLabel: candidate.matchFinderLabel,
    reasoning: candidate.reasoning,
    suggestionBasis: candidate.suggestionBasis,
    suggestionId: candidate.suggestionId,
    matchHighlights: candidate.matchHighlights,
  };
}

/**
 * Codes on which the deck stops and the shell re-reads the state: matching was turned off elsewhere
 * (403 MATCHING_OFF) or the member reached capacity (403 DISCOVERY_PAUSED).
 */
const DECK_REFUSALS = new Set(['MATCHING_OFF', 'DISCOVERY_PAUSED']);

/** Shown when the deck fails to load and the error carries no text of its own. */
export const DISCOVER_LOAD_FAILED_COPY = 'Unable to load discovery candidates. Please try again.';

/** A swipe refused as MATCHING_OFF / DISCOVERY_PAUSED means the state we hold is stale: re-read it. */
function refreshStateOnDeckRefusal(err: unknown): void {
  const code = errorCode(err);
  if (errorStatus(err) === 403 && code && DECK_REFUSALS.has(code)) void refreshUserStateInStore();
}

/**
 * The discover deck. Runs only while `enabled` (matching ON, a free slot, no pending downgrade choice;
 * see lib/app-mode.ts `canDiscover`) — nothing here may reach Matching for a chat-only member.
 *
 * Each card is hydrated with `GET /profile/{id}/matching` through the page's view pass, and the
 * member's own hook partners are dropped before anything is shown (R20): Matching learns of a new
 * hook a second or two after State, so a page fetched in between can still carry the partner.
 */
export function useCandidates(
  activeCoords: Coordinates | undefined,
  options: { enabled: boolean; visible?: boolean; topics?: string[]; hooks?: readonly Hook[]; onRefused?: () => void }
) {
  const currentUser = useAppStore((s) => s.currentUser);
  const { enabled, hooks, onRefused } = options;
  const visibleAtLoad = useRef(options.visible);
  visibleAtLoad.current = options.visible;
  const timer = useRef<DeckTiming | undefined>(undefined);
  useEffect(() => { if (!options.visible) timer.current?.cancel(); }, [options.visible]);
  const topicKey = JSON.stringify(options.topics ?? []);
  const [loadedKey, setLoadedKey] = useState('');
  const [candidatesList, setCandidatesList] = useState<DiscoveryCandidate[]>([]);
  // Discovery category (Super+ may narrow the feed). availableCategories comes from the backend, so the
  // selector never hard-codes tier rules.
  const [category, setCategory] = useState<DiscoveryCategory>('ALL');
  const [availableCategories, setAvailableCategories] = useState<DiscoveryCategory[]>(['ALL']);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<ApiError | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const onRefusedRef = useRef(onRefused);
  onRefusedRef.current = onRefused;

  // Resolve coordinates: explicit activeCoords -> currentUser.location -> Tier 2/3 fallback
  const resolvedCoords = useMemo(() => {
    if (activeCoords && isValidCoordinate(activeCoords.lat, activeCoords.lon)) {
      return activeCoords;
    }
    const storeLat = currentUser?.location?.lat;
    const storeLon = currentUser?.location?.lng;
    if (isValidCoordinate(storeLat, storeLon)) {
      return { lat: storeLat!, lon: storeLon! };
    }
    return resolveFallbackCoordinates(currentUser?.currentLocation || currentUser?.hometown).coords;
  }, [activeCoords, currentUser?.location?.lat, currentUser?.location?.lng, currentUser?.currentLocation, currentUser?.hometown]);

  const lat = resolvedCoords.lat;
  const lon = resolvedCoords.lon;
  const key = JSON.stringify([currentUser?.id, lat, lon, category, topicKey, refreshKey]);

  useEffect(() => {
    let active = true;
    if (!enabled) {
      setLoadedKey('');
      setCandidatesList([]);
      setError(null);
      setLoading(false);
      return;
    }
    const sample = visibleAtLoad.current && !document.hidden ? deckTiming(topicKey !== '[]') : undefined;
    timer.current = sample;
    async function fetchDiscover() {
      setLoading(true);
      setError(null);
      try {
        const topics = JSON.parse(topicKey) as string[];
        const res = topics.length
          ? await MatchingApi.discover(lat, lon, 'ALL', topics)
          : await MatchingApi.discover(lat, lon, category);
        sample?.responded();
        if (!active) return;
        if (Array.isArray(res?.availableCategories) && res.availableCategories.length > 0) {
          setAvailableCategories(res.availableCategories);
        }
        // Drop own hook partners BEFORE hydrating, so not even their profile is fetched.
        const page = dropHookPartners(res?.candidates ?? [], useAppStore.getState().userState?.hooks);

        // Keep the server's order. Resolve a small window concurrently and show
        // the first authorized profile without waiting for the tail of the page.
        const mapped: DiscoveryCandidate[] = [];
        const ready = new Map<number, DiscoveryCandidate | null>();
        let next = 0;
        let prefix = 0;
        let failedReads = 0;
        const hydrate = async (candidate: (typeof page)[number]) => {
          const fallback = toDiscoveryCandidate(candidate);
          try {
            const profile = await ProfileApi.getMatching(String(candidate.userId));
            const photos = profile.pictures ?? [];
            return {
              ...fallback,
              ...profile,
              id: String(candidate.userId),
              userId: String(candidate.userId),
              name: profile.displayName || fallback.name,
              displayName: profile.displayName || fallback.name,
              age: profile.age ?? fallback.age,
              bio: profile.bio || fallback.bio,
              photos: photos.length > 0 ? photos : fallback.photos,
              pictures: photos.length > 0 ? photos : fallback.photos,
              distance: candidate.distanceKm,
              distanceKm: candidate.distanceKm,
              score: candidate.score,
              ...finderOf(candidate),
              ...(res.viewPass && { swipePass: res.viewPass }),
            } as DiscoveryCandidate;
          } catch (pErr) {
            // The page can outlive a member's availability. Only the normal profile read
            // authorizes a card. Never turn its 404 into a swipeable placeholder.
            if (errorStatus(pErr) !== 404) failedReads++;
            return null;
          }
        };
        const worker = async () => {
          while (active && next < page.length) {
            const index = next++;
            ready.set(index, await hydrate(page[index]));
            if (!active) return;
            const previousCount = mapped.length;
            while (ready.has(prefix)) {
              const profile = ready.get(prefix);
              ready.delete(prefix++);
              if (profile) mapped.push(profile);
            }
            if (mapped.length > previousCount) {
              setCandidatesList(mapped.slice());
              setLoadedKey(key);
              setLoading(false);
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, page.length) }, worker));
        if (active) {
          if (failedReads && !mapped.length) throw new Error('Could not open these profiles. Please retry.');
          setCandidatesList(mapped);
          setError(null);
        }
      } catch (err: any) {
        sample?.responded();
        console.error('Matching discover error:', err);
        if (active) {
          setCandidatesList([]);
          const code = errorCode(err);
          // PREMIUM_REQUIRED without a category: the server's web rule (Discover on the web is
          // Infinity only) refused a tier we hold as Infinity, so the tier changed (a downgrade).
          const webDiscoverRefused = code === 'PREMIUM_REQUIRED' && (topicKey !== '[]' || !category || category === 'ALL');
          if (errorStatus(err) === 403 && code && (DECK_REFUSALS.has(code) || webDiscoverRefused)) {
            // Not an error to show: the shell re-reads the state and switches to the paused overlay,
            // the chat-only tabs, or (after a downgrade) the Discover preview with the upgrade.
            setError(null);
            onRefusedRef.current?.();
            return;
          }
          // SDK exceptions carry the text in `error` (their `message` is "UnknownError").
          const message = errorMessage(err, DISCOVER_LOAD_FAILED_COPY);
          const status = errorStatus(err) ?? 500;
          const apiError =
            err instanceof ApiError
              ? err
              : new ApiError(message, status, code, err);
          setError(apiError);
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    const cancelHidden = () => { if (document.hidden) sample?.cancel(); };
    if (sample) document.addEventListener('visibilitychange', cancelHidden);
    void fetchDiscover().finally(() => { if (active) setLoadedKey(key); });
    return () => {
      if (sample) document.removeEventListener('visibilitychange', cancelHidden);
      sample?.cancel();
      active = false;
    };
  }, [enabled, lat, lon, key, topicKey, category]);

  const refresh = useCallback(() => {
    setRefreshKey((prev) => prev + 1);
  }, []);

  // A hook formed while this page was on screen (accepting a request, a mutual like) removes the new
  // partner from the cards still to come.
  const visible = useMemo(() => dropHookPartners(candidatesList, hooks), [candidatesList, hooks]);

  return {
    timing: enabled && loadedKey === key && options.visible ? timer.current : undefined,
    candidates: enabled && loadedKey === key ? visible : [],
    loading: enabled && (loading || loadedKey !== key),
    error: loadedKey === key ? error : null,
    refresh,
    category,
    availableCategories,
    setCategory,
  };
}

/** Pass and like share the same pending state and mode-change recovery. */
export function useSwipe() {
  const [loading, setLoading] = useState(false);

  async function submit<T>(action: () => Promise<T>) {
    setLoading(true);
    try {
      return await action();
    } catch (error) {
      refreshStateOnDeckRefusal(error);
      throw error;
    } finally {
      setLoading(false);
    }
  }

  return {
    loading,
    pass: (id: string, viewPass?: string) => submit(() => viewPass ? MatchingApi.pass(id, undefined, viewPass) : MatchingApi.pass(id)),
    like: (input: Parameters<typeof MatchingApi.like>[0]) => submit(() => MatchingApi.like(input)),
  };
}

/**
 * Received likes ("Likes you"): who liked the caller, on which profile element, with what comment.
 * Refetches on demand via {@link refresh} or `sort` changes.
 */
export function useReceivedLikes(enabled = true, sort?: ReceivedLikesSort) {
  const [nextPage, setNextPage] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);
  const [likes, setLikes] = useState<ReceivedLike[]>([]);
  const [readyUntil, setReadyUntil] = useState<string>();
  const [windowGoal, setWindowGoal] = useState<{goal?: string; mode?: string}>({});
  const [loadedSort, setLoadedSort] = useState(sort);
  const [sample, setSample] = useState<{ start: number; end: number; offset: number; more: boolean }>();
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<ApiError | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const onUpdated = () => setRefreshKey((k) => k + 1);
    window.addEventListener('onehook:likes-updated', onUpdated);
    return () => window.removeEventListener('onehook:likes-updated', onUpdated);
  }, []);

  useEffect(() => {
    let active = true;
    ++generation.current;
    setNextPage(undefined);
    setLoadingMore(false);
    setReadyUntil(undefined);
    setWindowGoal({});
    setLikes([]);
    setCount(0);
    setError(null);
    // /matching/likes is a Matching route: never called unless the member's matching is ON.
    if (!enabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setSample(undefined);
    const start = performance.now();
    const visible = !document.hidden;
    MatchingApi.getReceivedLikes(sort)
      .then((res) => {
        if (!active) return;
        setLoadedSort(sort);
        setReadyUntil(res?.readyUntil);
        setNextPage(res?.nextPageToken);
        setWindowGoal({ goal: res?.datingGoal, mode: res?.datingGoalMode });
        setLikes(Array.isArray(res?.likes) ? res.likes : []);
        setCount(typeof res?.count === 'number' ? res.count : 0);
      })
      .catch((err) => {
        if (!active) return;
        setLoadedSort(sort);
        setError(err instanceof ApiError ? err : new ApiError(errorMessage(err, 'Failed to load likes'), err?.status || 500, err?.code));
      })
      .finally(() => {
        if (active) {
          if (visible && !document.hidden) setSample({ start, end: performance.now(), offset: 0, more: false });
          setLoading(false);
        }
      });
    return () => {
      active = false;
      ++generation.current;
    };
  }, [refreshKey, enabled, sort]);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    if (!readyUntil) return;
    const ms = Date.parse(readyUntil) - Date.now();
    if (!(ms > 0)) return;
    const handle = window.setTimeout(refresh, ms + 250);
    return () => window.clearTimeout(handle);
  }, [readyUntil, refresh]);
  const loadMore = useCallback(async () => {
    if (!enabled || loading || loadingMore || !nextPage || loadedSort !== sort) return;
    const current = generation.current;
    setLoadingMore(true);
    setSample(undefined);
    const start = performance.now();
    const visible = !document.hidden;
    try {
      const page = await MatchingApi.getReceivedLikes(sort, nextPage);
      if (current !== generation.current) return;
      if (sort === 'BEST_FIT' && page.readyUntil !== readyUntil) return refresh();
      setLikes((previous) => {
        const seen = new Set(previous.map((like) => like.fromUserId));
        return [...previous, ...page.likes.filter((like) => !seen.has(like.fromUserId))];
      });
      if (visible && !document.hidden) setSample({ start, end: performance.now(), offset: likes.length, more: true });
      setNextPage(page.nextPageToken);
      setCount(page.count);
    } catch {
      // The anchor may have been withdrawn or blocked since the previous page.
      if (current === generation.current) refresh();
    } finally {
      if (current === generation.current) setLoadingMore(false);
    }
  }, [enabled, loading, loadingMore, nextPage, loadedSort, sort, readyUntil, refresh, likes.length]);

  const switching = enabled && loadedSort !== sort;
  return {
    sample: switching ? undefined : sample,
    likes: switching ? [] : likes,
    hasMore: !switching && !!nextPage,
    loadMore,
    loadingMore,
    count: switching ? 0 : count,
    windowGoal: switching ? {} : windowGoal,
    readyUntil: switching ? undefined : readyUntil,
    loading: loading || switching,
    error: switching ? null : error,
    refresh,
  };
}

/**
 * A locally-selected or recorded attachment, ready to encrypt and send. `blob` is the PLAINTEXT file;
 * it is encrypted per-attachment inside {@link useChatMessages.sendAttachment} and never leaves the
 * device in the clear. Metadata (dimensions/duration/waveform/thumbnail) is best-effort and drives
 * only how the bubble renders.
 */
export interface OutgoingAttachment {
  blob: Blob;
  kind: AttachmentKind;
  mime: string;
  name: string;
  size: number;
  durationMs?: number;
  width?: number;
  height?: number;
  waveform?: number[];
  thumbnail?: string;
  caption?: string;
}

/** Phase of an outgoing attachment: uploading its ciphertext, sending the message, done, or failed. */
export type AttachmentPhase = 'uploading' | 'sending' | 'failed';

/** Per-message transfer state the bubble reads to draw a progress bar or a retry affordance. */
export interface AttachmentTransferState {
  phase: AttachmentPhase;
  /** 0..1 upload fraction; meaningful during the `uploading` phase. */
  progress: number;
}

/**
 * Everything needed to (re)run an outgoing attachment. The ciphertext and key material are computed
 * once and reused across retries — re-encrypting would waste work and, worse, a retry that produced a
 * new key/nonce could leave a half-uploaded object under a now-orphaned key.
 */
interface PendingAttachmentUpload {
  attachment: OutgoingAttachment;
  ciphertext: Uint8Array;
  contentKey: string;
  nonce: string;
  /** Unpadded base64url SHA-256 of the PLAINTEXT file bytes (the envelope's `sha256`). */
  sha256: string;
  options?: {
    replyToMessageId?: string;
    replyToTimestamp?: number;
    expireSeconds?: number;
  };
}

/**
 * Chat messaging hook backed by AppSync GraphQL. Reads history via `getMessages`,
 * sends via `sendMessage`, and live-updates via the `onNewMessage` subscription.
 * Delivery/read receipts are available to all tiers (including MUST).
 */
/**
 * The member's chat privacy settings as last read, kept across conversations so a newly opened chat
 * knows at once whether it may send read receipts. Read receipts go only once the setting is KNOWN:
 * until then (or when it cannot be read) none is sent, so "Read receipts off" never leaks one.
 */
let lastChatPrivacy: { userId: string; readReceipts: boolean } | null = null;

export function useChatMessages(matchId: string, recipientId?: string) {
  const { currentUser } = useAppStore();
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [reactionsByMessage, setReactionsByMessage] = useState<Record<string, Record<string, string>>>({});
  const [starredIds, setStarredIds] = useState<Set<string>>(new Set());
  const [peerTyping, setPeerTyping] = useState(false);
  const [peerPresence, setPeerPresence] = useState<PresenceUpdate | null>(null);
  const [peerScreenshotAt, setPeerScreenshotAt] = useState<number | null>(null);
  const [chatPrivacy, setChatPrivacy] = useState<{
    readReceipts: boolean;
    typingIndicators: boolean;
    lastSeenVisibility: string;
    defaultDisappearingSeconds: number;
  }>({
    readReceipts:
      lastChatPrivacy && lastChatPrivacy.userId === currentUser?.id ? lastChatPrivacy.readReceipts : true,
    typingIndicators: false,
    lastSeenVisibility: 'NOBODY',
    defaultDisappearingSeconds: 0,
  });
  /** True once this member's readReceipts setting is known (from a read now, or earlier in the session). */
  const [privacyKnown, setPrivacyKnown] = useState(
    () => Boolean(currentUser?.id) && lastChatPrivacy?.userId === currentUser?.id
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  /**
   * Set when the account was reset. Messages older than this can never be opened again on this
   * account, so the UI must show one marker rather than a "restore from another device" prompt that
   * cannot possibly succeed.
   */
  const [historyHorizon, setHistoryHorizon] = useState<number | undefined>();

  /**
   * Per-conversation object-URL cache for decrypted attachments, plus the per-message transfer state
   * and the retry payloads for in-flight sends. The cache instance is stable for the life of this
   * conversation and revokes every decrypted blob when the conversation changes or unmounts (see the
   * effect below) — decrypted media must not outlive the thread that showed it.
   */
  const attachmentCacheRef = useRef<AttachmentObjectUrlCache | null>(null);
  if (attachmentCacheRef.current === null) {
    attachmentCacheRef.current = new AttachmentObjectUrlCache();
  }
  const [attachmentTransfers, setAttachmentTransfers] = useState<
    Record<string, AttachmentTransferState>
  >({});
  const pendingUploadsRef = useRef<Map<string, PendingAttachmentUpload>>(new Map());

  const myId = currentUser?.id;

  const encryptionManager = useMemo(() => (myId ? new ChatEncryptionManager(myId) : null), [myId]);

  useEffect(() => {
    if (!encryptionManager) return;
    encryptionManager.initialize().catch(console.error);
    // Best effort: without the horizon the UI simply falls back to offering recovery, which is the
    // correct behaviour for an account that was never reset.
    encryptionManager
      .historyHorizon()
      .then(setHistoryHorizon)
      .catch(() => undefined);
  }, [encryptionManager]);

  // Revoke every decrypted-attachment object URL when the conversation changes or the view unmounts.
  // Without this, plaintext media (whole decrypted videos) would linger in memory for the session —
  // both a leak and a privacy problem. The cache instance itself is reused; only its contents go.
  useEffect(() => {
    const cache = attachmentCacheRef.current;
    return () => cache?.revokeAll();
  }, [matchId]);

  const createMessageId = useCallback(() => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `msg_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  }, []);

  const decryptInbound = useCallback(
    async (ciphertext: string): Promise<{ text: string; undecryptable: boolean }> => {
      // Wire v2 envelopes carry their own wrapped content key, so decryption needs neither the peer's
      // identity nor a network round-trip — a message opens even before the peer profile resolves.
      if (!encryptionManager) return { text: '[Unable to decrypt]', undecryptable: false };
      try {
        return {
          text: await encryptionManager.decryptMessage(matchId, ciphertext),
          undecryptable: false,
        };
      } catch (err) {
        // Only "no key on this device" is recoverable — that is history written before this device
        // was registered, and history recovery fixes it. Everything else (transport, malformed
        // envelope, retired format) stays a plain error so the UI does not promise a fix that cannot
        // work.
        if (isUndecryptableMessageError(err)) {
          return { text: '', undecryptable: true };
        }
        return { text: '[Unable to decrypt]', undecryptable: false };
      }
    },
    [encryptionManager, matchId]
  );

  /**
   * Opens a received chat MESSAGE: decrypts it and verifies its franking commitment against the real
   * sender (lib/chat-inbound.ts). Reactions are not franked and keep using `decryptInbound`.
   */
  const openInbound = useCallback(
    (message: Pick<ChatMessageExtended, 'senderId' | 'ciphertext' | 'commitment'>) =>
      openInboundMessage(
        encryptionManager ? (ciphertext) => encryptionManager.openMessage(matchId, ciphertext) : null,
        { matchId, senderId: message.senderId, ciphertext: message.ciphertext, commitment: message.commitment }
      ),
    [encryptionManager, matchId]
  );

  /**
   * Opens a live-location update and verifies it like a message (message-franking.md §6a): the
   * commitment is checked against the row's publisher (`userId`) and the exact decrypted bytes.
   */
  const openLiveUpdate = useCallback(
    (row: { userId: string; ciphertext: string; commitment: string | null }) =>
      openInboundMessage(
        encryptionManager ? (ciphertext) => encryptionManager.openMessage(matchId, ciphertext) : null,
        { matchId, senderId: row.userId, ciphertext: row.ciphertext, commitment: row.commitment }
      ),
    [encryptionManager, matchId]
  );

  const openReactionsMap = useCallback(
    async (rawJson?: string | null): Promise<Record<string, string>> => {
      const cipherMap = parseReactionsMap(rawJson);
      const out: Record<string, string> = {};
      await Promise.all(
        Object.entries(cipherMap).map(async ([uid, ct]) => {
          const dec = await decryptInbound(ct);
          if (!dec.undecryptable) {
            const normalized = normalizeReactionSet(dec.text);
            if (normalized) out[uid] = normalized;
          }
        })
      );
      return out;
    },
    [decryptInbound]
  );

  const privacyRevision = useRef(0);
  const applyChatSettings = useCallback((s: ChatSettings) => {
    ++privacyRevision.current;
    setChatPrivacy({
      readReceipts: Boolean(s.readReceipts),
      typingIndicators: Boolean(s.typingIndicators),
      lastSeenVisibility: s.lastSeenVisibility ?? 'EVERYONE',
      defaultDisappearingSeconds: Number(s.defaultDisappearingSeconds ?? 0),
    });
    if (myId) {
      lastChatPrivacy = { userId: myId, readReceipts: Boolean(s.readReceipts) };
      setPrivacyKnown(true);
    }
  }, [myId]);

  const refreshChatSettings = useCallback(async () => {
    const revision = ++privacyRevision.current;
    try {
      const settings = await ChatSettingsApi.get();
      if (revision === privacyRevision.current) applyChatSettings(settings);
    } catch {
      /* keep the last known settings when unavailable */
    }
  }, [applyChatSettings]);

  const fetchMessages = useCallback(async () => {
    if (!matchId) return;

    try {
      setLoading(true);
      setError(null);
      setPeerTyping(false);
      setPeerPresence(null);
      if (encryptionManager && recipientId) {
        try {
          await encryptionManager.ensureSession(recipientId, matchId);
        } catch (sessionErr) {
          console.warn('Could not establish chat encryption session:', sessionErr);
        }
      }
      const [result, starredRecords] = await Promise.all([
        ChatMessagingApi.getMessages(matchId),
        ChatMessagingApi.getStarredMessages(matchId).catch(() => []),
      ]);
      void refreshChatSettings();

      const nextReactions: Record<string, Record<string, string>> = {};
      const processed = await Promise.all(
        result.map(async (message) => {
          const opened = await openInbound(message);
          if (message.reactions) {
            const reactions = await openReactionsMap(message.reactions);
            if (Object.keys(reactions).length > 0) {
              nextReactions[message.messageId] = reactions;
            }
          }
          return inboundMessageView(message, opened, myId);
        })
      );

      setMessages(processed);
      setReactionsByMessage(nextReactions);
      setStarredIds(new Set(starredRecords.map((r) => r.messageId)));
      // This device now holds (and has opened) every partner message of the read: delivered, at once.
      for (const message of result) {
        if (message.senderId !== myId) chatReceipts.delivered(matchId, message, myId);
      }
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setLoading(false);
    }
  }, [matchId, myId, openInbound, openReactionsMap, refreshChatSettings, encryptionManager, recipientId]);

  // Page the FULL evidence window (last 200 messages / 30 days — docs/MODERATION.md §2) for the
  // optional chat share. `getMessages` returns one oldest-first DynamoDB page per call, so the live
  // `messages` snapshot (a single page) can omit the most recent messages in a long chat. This pages
  // forward to completeness (capped) and opens each message with the SAME path the UI uses, keeping its
  // franking material: report evidence is the Chat service's certificates of these messages
  // (message-franking.md §8), so only verifiable ones can go; a live location is its start point here
  // and moves to the share's latest verified update in the chat (`withLiveUpdates`). Nothing leaves the
  // device here.
  const loadEvidenceWindow = useCallback(async (): Promise<SourceMessage[]> => {
    if (!matchId) return [];
    const raw = await collectWindowPages<ChatMessageExtended>(
      {
        fetchPage: (after) => ChatMessagingApi.getMessages(matchId, after),
        getTimestamp: (m) => Number(m.timestamp),
        getId: (m) => String(m.messageId),
      },
      {}
    );
    const out: SourceMessage[] = [];
    for (const m of raw) {
      const opened = await openInbound(m);
      out.push(
        evidenceSourceMessage(
          {
            messageId: m.messageId,
            timestamp: Number(m.timestamp),
            ciphertext: opened.text,
            undecryptable: opened.undecryptable,
            status: m.status,
            ...(opened.franking ? { franking: opened.franking } : {}),
          },
          m.senderId === myId
        )
      );
    }
    return out;
  }, [matchId, myId, openInbound]);

  useEffect(() => {
    void fetchMessages();
  }, [fetchMessages]);

  // Live updates via AppSync subscriptions (messages, receipts, deletions, reactions, typing, presence, screenshots).
  useEffect(() => {
    if (!matchId) return;
    let typingTimeout: number | undefined;
    const unsubMsg = ChatMessagingApi.subscribeToNewMessages(matchId, (m) => {
      void (async () => {
        const isMe = m.senderId === myId;
        const opened = await openInbound(m);
        if (!isMe) setPeerTyping(false);
        if (m.reactions) {
          const reactions = await openReactionsMap(m.reactions);
          if (Object.keys(reactions).length > 0) {
            setReactionsByMessage((prev) => ({ ...prev, [m.messageId]: reactions }));
          }
        }
        setMessages((prev) => {
          if (prev.some((p) => p.messageId === m.messageId)) return prev;
          return [...prev, inboundMessageView(m, opened, myId)];
        });
        // Received and decrypted: delivered now, whatever screen shows it (read follows if it is on screen).
        if (!isMe) chatReceipts.delivered(matchId, m, myId);
      })();
    });
    // The sender's ticks, live: one bubble moves in place, never backwards (receipts can arrive out of
    // order). `r.timestamp` is the message's own timestamp, so the receipt time is the arrival time.
    const unsubStatus = ChatMessagingApi.subscribeToStatusUpdates(matchId, (r) => {
      setMessages((prev) => applyReceipt(prev, r));
    });
    const unsubDelete = ChatMessagingApi.subscribeToDeletions(matchId, (d) => {
      setMessages((prev) => prev.filter((m) => m.messageId !== d.messageId && m.timestamp !== d.timestamp));
    });
    const unsubReactions = ChatMessagingApi.subscribeToReactions(matchId, (r) => {
      void (async () => {
        if (!r.reaction) {
          setReactionsByMessage((prev) => {
            const current = { ...(prev[r.messageId] ?? {}) };
            delete current[r.userId];
            return { ...prev, [r.messageId]: current };
          });
          return;
        }
        const dec = await decryptInbound(r.reaction);
        if (dec.undecryptable) return;
        const setStr = normalizeReactionSet(dec.text);
        setReactionsByMessage((prev) => {
          const current = { ...(prev[r.messageId] ?? {}) };
          if (setStr) current[r.userId] = setStr;
          else delete current[r.userId];
          return { ...prev, [r.messageId]: current };
        });
      })();
    });
    const unsubTyping = ChatMessagingApi.subscribeToTyping(matchId, (t) => {
      if (t.userId === myId) return;
      setPeerTyping(Boolean(t.isTyping));
      if (typingTimeout) window.clearTimeout(typingTimeout);
      if (t.isTyping) {
        typingTimeout = window.setTimeout(() => setPeerTyping(false), 6000);
      }
    });
    const unsubPresence = ChatMessagingApi.subscribeToPresence(matchId, (p) => {
      if (p.userId === myId) return;
      setPeerPresence(p);
    });
    const unsubScreenshots = ChatMessagingApi.subscribeToScreenshots(matchId, (s) => {
      if (s.userId === myId) return;
      setPeerScreenshotAt(s.timestamp || Date.now());
    });
    return () => {
      if (typingTimeout) window.clearTimeout(typingTimeout);
      unsubMsg();
      unsubStatus();
      unsubDelete();
      unsubReactions();
      unsubTyping();
      unsubPresence();
      unsubScreenshots();
    };
  }, [matchId, myId, decryptInbound, openInbound, openReactionsMap]);

  // Publish ephemeral presence when open (honoring lastSeenVisibility).
  useEffect(() => {
    if (!matchId || !myId || chatPrivacy.lastSeenVisibility === 'NOBODY') return;
    void ChatMessagingApi.updatePresence(matchId, myId, 'ONLINE').catch(() => undefined);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void ChatMessagingApi.updatePresence(matchId, myId, 'OFFLINE').catch(() => undefined);
      } else {
        void ChatMessagingApi.updatePresence(matchId, myId, 'ONLINE').catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void ChatMessagingApi.updatePresence(matchId, myId, 'OFFLINE').catch(() => undefined);
    };
  }, [matchId, myId, chatPrivacy.lastSeenVisibility]);

  const sendMessage = useCallback(
    async (plaintext: string, options: SendMessageOptions = {}) => {
      if (!encryptionManager || !recipientId || !matchId) return;

      const messageId = createMessageId();
      const timestamp = Date.now();
      const expireSeconds =
        options.expireSeconds ??
        (chatPrivacy.defaultDisappearingSeconds > 0 ? chatPrivacy.defaultDisappearingSeconds : undefined);

      // Encrypt and frank locally (the commitment travels with the message; this device keeps the exact
      // bytes and franking key so it can certify its own message later), optimistically render plaintext.
      const { ciphertext, commitment, franking } = await encryptionManager.sealMessage(
        recipientId,
        matchId,
        plaintext
      );

      const tempMessage: ChatMessageView = {
        messageId,
        matchId,
        senderId: 'me',
        ciphertext: plaintext,
        timestamp,
        status: MessageStatus.Sending,
        replyToMessageId: options.replyToMessageId ?? null,
        replyToTimestamp: options.replyToTimestamp ?? null,
      };
      setMessages((prev) => [...prev, tempMessage]);

      try {
        const sent = await ChatMessagingApi.sendMessage(matchId, myId || 'me', ciphertext, commitment, {
          ...options,
          ...(expireSeconds ? { expireSeconds } : {}),
        });
        if (expireSeconds) {
          recordSentDisappearingSeconds(sent.messageId, expireSeconds);
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.messageId === messageId
              ? {
                  ...m,
                  messageId: sent.messageId,
                  timestamp: sent.timestamp,
                  status: MessageStatus.Sent,
                  verifiable: true,
                  franking,
                }
              : m
          )
        );
        return { messageId: sent.messageId, timestamp: sent.timestamp, status: MessageStatus.Sent };
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) => (m.messageId === messageId ? { ...m, status: MessageStatus.Failed } : m))
        );
        setError(err as ApiError);
        throw err;
      }
    },
    [createMessageId, myId, matchId, encryptionManager, recipientId, chatPrivacy.defaultDisappearingSeconds]
  );

  const sealPayload = useCallback(
    async (plaintext: string): Promise<{ ciphertext: string; commitment: string }> => {
      if (!encryptionManager || !recipientId || !matchId) {
        throw new Error('This conversation is not ready to send yet.');
      }
      // Franked like a message (message-franking.md §6a): the commitment comes from this update's own
      // content key, this member as the publisher, the matchId and the exact bytes sealed.
      const sealed = await encryptionManager.sealMessage(recipientId, matchId, plaintext);
      return { ciphertext: sealed.ciphertext, commitment: sealed.commitment };
    },
    [encryptionManager, recipientId, matchId]
  );

  /**
   * Runs one outgoing-attachment attempt for an already-registered pending upload. Shared by the first
   * send and by retry so the two can never drift apart.
   *
   * A FRESH upload URL (hence a fresh object key) is requested on every attempt: the presigned URL is
   * short-lived, so a retry after a failure must not reuse a possibly-expired one. Because the object
   * key can therefore change between attempts, the envelope — and the optimistic message body that
   * carries it — is rebuilt each time, and the local blob is re-seeded into the cache under the new key
   * so the sender's own bubble keeps rendering without a download.
   */
  const runAttachmentUpload = useCallback(
    async (messageId: string): Promise<void> => {
      const cache = attachmentCacheRef.current;
      const pending = pendingUploadsRef.current.get(messageId);
      if (!encryptionManager || !recipientId || !matchId || !cache || !pending) return;

      const { attachment, ciphertext, contentKey, nonce, sha256 } = pending;
      setAttachmentTransfers((prev) => ({
        ...prev,
        [messageId]: { phase: 'uploading', progress: 0 },
      }));
      setMessages((prev) =>
        prev.map((m) => (m.messageId === messageId ? { ...m, status: MessageStatus.Sending } : m))
      );

      try {
        // Size is validated before this call (see sendAttachment); guard again defensively so a
        // retry can never slip an over-cap object past the signed-length contract.
        assertCiphertextWithinLimit(ciphertext.byteLength);
        const { objectKey, uploadUrl } = await ChatApi.getMediaUploadUrl(
          matchId,
          ciphertext.byteLength,
          attachment.kind
        );

        const envelope: AttachmentEnvelope = {
          v: 1,
          kind: attachment.kind,
          objectKey,
          contentKey,
          nonce,
          mime: attachment.mime,
          name: attachment.name,
          size: attachment.size,
          sha256,
        };
        if (attachment.durationMs != null) envelope.durationMs = attachment.durationMs;
        if (attachment.width != null) envelope.width = attachment.width;
        if (attachment.height != null) envelope.height = attachment.height;
        if (attachment.waveform?.length) envelope.waveform = attachment.waveform;
        if (attachment.thumbnail) envelope.thumbnail = attachment.thumbnail;
        if (attachment.caption) envelope.caption = attachment.caption;

        const framed = frameAttachment(envelope);
        cache.seedLocal(objectKey, attachment.blob);
        // Reflect the real envelope in the optimistic bubble so it renders the attachment immediately.
        setMessages((prev) =>
          prev.map((m) => (m.messageId === messageId ? { ...m, ciphertext: framed } : m))
        );

        const onProgress: ProgressCallback = (fraction) =>
          setAttachmentTransfers((prev) => ({
            ...prev,
            [messageId]: { phase: 'uploading', progress: fraction },
          }));
        await putCiphertext(uploadUrl, ciphertext, onProgress);

        setAttachmentTransfers((prev) => ({
          ...prev,
          [messageId]: { phase: 'sending', progress: 1 },
        }));
        const sealed = await encryptionManager.sealMessage(recipientId, matchId, framed);
        const expireSeconds =
          pending.options?.expireSeconds ??
          (chatPrivacy.defaultDisappearingSeconds > 0 ? chatPrivacy.defaultDisappearingSeconds : undefined);
        const sent = await ChatMessagingApi.sendMessage(matchId, myId || 'me', sealed.ciphertext, sealed.commitment, {
          contentType:
            attachment.kind === 'image'
              ? 'IMAGE'
              : attachment.kind === 'audio'
                ? 'VOICE'
                : 'FILE',
          replyToMessageId: pending.options?.replyToMessageId,
          replyToTimestamp: pending.options?.replyToTimestamp,
          ...(expireSeconds ? { expireSeconds } : {}),
        });
        if (expireSeconds) {
          recordSentDisappearingSeconds(sent.messageId, expireSeconds);
        }

        // Swap to the server message id so the onNewMessage echo of our own send dedupes against this
        // bubble instead of appending a duplicate — the same reason plain sendMessage swaps the id.
        setMessages((prev) =>
          prev.map((m) =>
            m.messageId === messageId
              ? {
                  ...m,
                  messageId: sent.messageId,
                  timestamp: sent.timestamp,
                  status: MessageStatus.Sent,
                  verifiable: true,
                  franking: sealed.franking,
                }
              : m
          )
        );
        pendingUploadsRef.current.delete(messageId);
        // Drop the transfer entry entirely: a sent attachment renders as a normal bubble, no overlay.
        setAttachmentTransfers((prev) => {
          const next = { ...prev };
          delete next[messageId];
          return next;
        });
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) =>
            m.messageId === messageId ? { ...m, status: MessageStatus.Failed } : m
          )
        );
        setAttachmentTransfers((prev) => ({
          ...prev,
          [messageId]: { phase: 'failed', progress: prev[messageId]?.progress ?? 0 },
        }));
        throw err;
      }
    },
    [encryptionManager, recipientId, matchId, myId]
  );

  const sendAttachment = useCallback(
    async (
      attachment: OutgoingAttachment,
      options?: { replyToMessageId?: string; replyToTimestamp?: number; expireSeconds?: number }
    ): Promise<void> => {
      if (!encryptionManager || !recipientId || !matchId) return;

      const bytes = new Uint8Array(await attachment.blob.arrayBuffer());
      // The envelope's `sha256` lets Mr OneHook check that an uploaded match-chat file is exactly the
      // one in the certified message (message-franking.md §4, §7).
      const sha256 = await sha256Base64Url(bytes);
      const { ciphertext, contentKey, nonce } = await encryptAttachment(bytes);
      // Reject over-size BEFORE the optimistic bubble appears, so the user sees a clean error rather
      // than a bubble that starts uploading and then fails.
      assertCiphertextWithinLimit(ciphertext.byteLength);
      const keyMaterial = encodeKeyMaterial(contentKey, nonce);

      const messageId = createMessageId();
      pendingUploadsRef.current.set(messageId, {
        attachment,
        ciphertext,
        contentKey: keyMaterial.contentKey,
        nonce: keyMaterial.nonce,
        sha256,
        options,
      });

      // Optimistic bubble: an empty body until runAttachmentUpload swaps in the framed envelope once
      // the object key exists. The transfer state (set inside runAttachmentUpload) is what the bubble
      // shows in the meantime, so an empty body never renders as a blank text bubble.
      const optimistic: ChatMessageView = {
        messageId,
        matchId,
        senderId: 'me',
        ciphertext: '',
        timestamp: Date.now(),
        status: MessageStatus.Sending,
        replyToMessageId: options?.replyToMessageId ?? null,
        replyToTimestamp: options?.replyToTimestamp ?? null,
      };
      setMessages((prev) => [...prev, optimistic]);

      await runAttachmentUpload(messageId);
    },
    [encryptionManager, recipientId, matchId, createMessageId, runAttachmentUpload]
  );

  const deleteOwnMessage = useCallback(
    async (messageId: string, timestamp: number): Promise<void> => {
      if (!matchId) return;
      await ChatMessagingApi.deleteMessage(matchId, timestamp);
      setMessages((prev) => prev.filter((m) => m.messageId !== messageId));
    },
    [matchId]
  );

  const reactToMessage = useCallback(
    async (messageId: string, nextSet: string | null, chosenEmoji?: string): Promise<void> => {
      if (!matchId || !myId || !encryptionManager || !recipientId) return;
      const target = messages.find((m) => m.messageId === messageId);
      if (!target) return;
      const previous = reactionsByMessage[messageId]?.[myId] ?? null;
      if (chosenEmoji) recordReactionUsage(myId, chosenEmoji);

      setReactionsByMessage((prev) => {
        const entry = { ...(prev[messageId] ?? {}) };
        if (nextSet) entry[myId] = nextSet;
        else delete entry[myId];
        return { ...prev, [messageId]: entry };
      });

      try {
        const cipher = nextSet
          ? await encryptionManager.encryptMessage(recipientId, matchId, nextSet)
          : null;
        await ChatMessagingApi.reactToMessage(matchId, target.timestamp, messageId, myId, cipher);
      } catch (err) {
        setReactionsByMessage((prev) => {
          const entry = { ...(prev[messageId] ?? {}) };
          if (previous) entry[myId] = previous;
          else delete entry[myId];
          return { ...prev, [messageId]: entry };
        });
        throw err;
      }
    },
    [matchId, myId, encryptionManager, recipientId, messages, reactionsByMessage]
  );

  const toggleStarred = useCallback(
    async (messageId: string): Promise<boolean> => {
      if (!matchId) return false;
      const next = !starredIds.has(messageId);
      setStarredIds((prev) => {
        const copy = new Set(prev);
        if (next) copy.add(messageId);
        else copy.delete(messageId);
        return copy;
      });
      try {
        await ChatMessagingApi.setMessageStarred(matchId, messageId, next);
        return next;
      } catch (err) {
        setStarredIds((prev) => {
          const copy = new Set(prev);
          if (next) copy.delete(messageId);
          else copy.add(messageId);
          return copy;
        });
        throw err;
      }
    },
    [matchId, starredIds]
  );

  const sendTyping = useCallback(
    (isTyping: boolean) => {
      if (!matchId || !myId || !chatPrivacy.typingIndicators) return;
      void ChatMessagingApi.sendTypingIndicator(matchId, myId, isTyping).catch(() => undefined);
    },
    [matchId, myId, chatPrivacy.typingIndicators]
  );

  /** Re-attempts a failed attachment send using its retained ciphertext + key material. */
  const retryAttachment = useCallback(
    async (messageId: string): Promise<void> => {
      await runAttachmentUpload(messageId);
    },
    [runAttachmentUpload]
  );

  // Receipts read the latest messages without re-creating the callbacks on every render.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const readReceiptsAllowed = privacyKnown && chatPrivacy.readReceipts;

  /** Delivered receipt for one partner message (sent once, retried on failure; see lib/chat-receipts). */
  const markAsDelivered = useCallback(
    async (messageId: string) => {
      const message = messagesRef.current.find((m) => m.messageId === messageId);
      if (!message || !matchId || message.senderId === 'me') return;
      chatReceipts.delivered(matchId, message, myId);
    },
    [matchId, myId]
  );

  /**
   * Read receipt for one partner message on screen. Honours the member's "Read receipts" setting
   * (client-enforced, Chat README): nothing is sent while it is off or not yet known.
   */
  const markAsRead = useCallback(
    async (messageId: string) => {
      if (!readReceiptsAllowed) return;
      const message = messagesRef.current.find((m) => m.messageId === messageId);
      if (!message || !matchId || message.senderId === 'me') return;
      if (chatReceipts.read(matchId, message, myId)) {
        setMessages((prev) =>
          prev.map((m) =>
            m.messageId === messageId
              ? { ...m, status: advanceStatus(m.status, MessageStatus.Read), readAt: m.readAt ?? Date.now() }
              : m
          )
        );
      }
    },
    [matchId, myId, readReceiptsAllowed]
  );

  return {
    messages,
    reactionsByMessage,
    starredIds,
    peerTyping,
    peerPresence,
    peerScreenshotAt,
    defaultDisappearingSeconds: chatPrivacy.defaultDisappearingSeconds,
    /** The member's read receipts are on (and known): only then does `markAsRead` send anything. */
    readReceiptsEnabled: readReceiptsAllowed,
    loading,
    error,
    sendMessage,
    sendAttachment,
    retryAttachment,
    deleteOwnMessage,
    reactToMessage,
    toggleStarred,
    sendTyping,
    refreshChatSettings,
    applyChatSettings,
    /** Per-message upload/send state for attachment bubbles (progress + retry affordance). */
    attachmentTransfers,
    /** Per-conversation cache resolving attachment envelopes to decrypted object URLs. */
    attachmentCache: attachmentCacheRef.current,
    markAsDelivered,
    markAsRead,
    refetch: fetchMessages,
    /** Page + decrypt the FULL evidence window (last 200 / 30 days) for the optional chat share. */
    loadEvidenceWindow,
    /** True when at least one message needs a history key this device does not have yet. */
    hasUndecryptable: messages.some((m) => m.undecryptable),
    /** Epoch start after a reset; messages older than this are permanently unreadable here. */
    historyHorizon,
    /**
     * Opens a live-location update of this conversation (same envelope, AAD and error mapping as
     * message bodies) and verifies its franking commitment against its publisher.
     */
    openLiveUpdate,
    /**
     * Seals a plaintext for this conversation exactly like a message body (same wire-v2 envelope,
     * targets and `matchId` AAD) without sending it, and franks it: the `ciphertext` and `commitment`
     * of a live-location update.
     */
    sealPayload,
  };
}

/**
 * Matching preferences (`/matching/{userId}/preferences`). A Matching route, so it loads only while
 * `enabled` (the member's matching is ON).
 */
export function usePreferences(userId: string | undefined, enabled: boolean) {
  const { currentUser } = useAppStore();
  const uid = userId || currentUser?.id || 'me';

  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    setPrefs(null);
    setError(null);
    if (!enabled) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const data = await PreferencesApi.get(uid, controller.signal);
      if (!controller.signal.aborted) setPrefs(data);
    } catch (err) {
      if (!controller.signal.aborted) setError(err as ApiError);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [uid, enabled]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  const save = useCallback(
    async (updates: Partial<UserPreferences>) => {
      // PUT replaces the entire set. Never save a partial form over an unread or stale account.
      const current = request.current;
      if (!enabled || !current || current.signal.aborted || !prefs || (prefs.userId && prefs.userId !== uid)) {
        throw new Error('Reload your preferences before saving.');
      }
      setSaving(true);
      try {
        const merged = { ...prefs, ...updates };
        const saved = await PreferencesApi.upsert(uid, merged);
        if (!current.signal.aborted) {
          setPrefs(saved?.preferenceVersion === undefined ? merged : { ...merged, preferenceVersion: saved.preferenceVersion });
        }
      } catch (err) {
        if (!current.signal.aborted && errorStatus(err) === 409) await load();
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [uid, enabled, prefs, load]
  );

  return { prefs, loading, saving, error, save, refetch: load };
}

/**
 * Chat profiles of hook partners (or request senders), keyed by user id, read with the State chat
 * pass. `undefined` while loading, `null` when the profile could not be opened (no pass covers them
 * any more, or the account is gone). Refetches only when the set of ids changes.
 */
export function usePartnerProfiles(peerIds: readonly string[]): Record<string, PartnerProfile | null | undefined> {
  const [profiles, setProfiles] = useState<Record<string, PartnerProfile | null>>({});
  const key = [...new Set(peerIds.filter(Boolean))].sort().join(',');
  const current = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    const ids = new Set(key ? key.split(',') : []);
    const reads = current.current;
    for (const id of reads.keys()) if (!ids.has(id)) reads.delete(id);
    // Appending a page must not fetch earlier pages' profiles again. Forget removed or locked
    // senders, including any in-flight response which completes after access changes.
    setProfiles((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => ids.has(id))));
    for (const id of ids) {
      if (reads.has(id)) continue;
      const read = ProfileApi.getChat(id)
        .then((p) => toPartnerProfile(p, id))
        .catch(() => null)
        .then((profile) => {
          if (reads.get(id) === read) setProfiles((prev) => ({ ...prev, [id]: profile }));
        });
      reads.set(id, read);
    }
  }, [key]);
  useEffect(() => () => current.current.clear(), []);

  return profiles;
}

/**
 * The member's hook requests (`GET /state/hook-requests`): received (locked rows name nobody) and sent.
 * Refetches whenever the store's `requestsVersion` moves (a HOOK_REQUESTED notification, an accept).
 */
export function useHookRequests(enabled = true) {
  const requestsVersion = useAppStore((s) => s.requestsVersion);
  const member = useAppStore((s) => s.userState?.userId);
  const [incoming, setIncoming] = useState<HookRequestItem[]>([]);
  const [outgoing, setOutgoing] = useState<HookRequestItem[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<unknown>(null);
  const [nonce, setNonce] = useState(0);
  const [order, setOrder] = useState<IncomingRequestPage['sort']>('RECENT');
  const [nextToken, setNextToken] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const generation = useRef(0);
  const appending = useRef(false);

  useEffect(() => {
    setIncoming([]);
    setOutgoing([]);
  }, [member]);

  useEffect(() => {
    if (!enabled) return;
    const revision = ++generation.current;
    appending.current = false;
    setLoading(true);
    setLoadingMore(false);
    setNextToken(undefined);
    setMoreFailed(false);
    Promise.all([StateApi.listIncomingRequests({ sort: order }), StateApi.listOutgoingRequests()])
      .then(([inc, out]) => {
        if (revision !== generation.current) return;
        setIncoming(inc.requests);
        setOutgoing(out.requests);
        setNextToken(inc.nextToken);
        setError(null);
      })
      .catch((err) => {
        if (revision === generation.current) setError(err);
      })
      .finally(() => {
        if (revision === generation.current) setLoading(false);
      });
    return () => { generation.current++; };
  }, [enabled, member, requestsVersion, nonce, order]);

  const loadMore = async () => {
    if (!enabled || loading || appending.current || !nextToken) return;
    const revision = generation.current;
    appending.current = true;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const page = await StateApi.listIncomingRequests({ sort: order, nextToken });
      if (revision !== generation.current) return;
      setIncoming((previous) => {
        const byId = new Map(previous.map((item) => [item.requestId, item]));
        for (const item of page.requests) byId.set(item.requestId, item);
        return [...byId.values()];
      });
      setNextToken(page.nextToken === nextToken ? undefined : page.nextToken);
    } catch {
      if (revision === generation.current) setMoreFailed(true);
    } finally {
      if (revision === generation.current) {
        appending.current = false;
        setLoadingMore(false);
      }
    }
  };

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { incoming, outgoing, loading, error, refresh, setOrder, hasMore: Boolean(nextToken), loadMore, loadingMore, moreFailed };
}

export function useCompleteOnboarding() {
  const { currentUser } = useAppStore();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const completeOnboarding = useCallback(async () => {
    if (!currentUser?.id) return;
    try {
      setLoading(true);
      setError(null);
      return await StateApi.completeOnboarding();
    } catch (err) {
      setError(err as ApiError);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [currentUser?.id]);

  return { completeOnboarding, loading, error };
}
