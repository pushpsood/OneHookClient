// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { MrOneHookPlan } from 'onehook-mr-onehook-client';
import { ToastProvider } from '../components/common/Toast';
import { AppContent } from '../app/AppContent';
import { useHookRequests } from '../hooks/use-api';
import { ChatView } from '../features/chat/ChatView';
import { HookRequestsSheet } from '../features/chat/HookRequestsSheet';
import { DiscoveryView } from '../features/discovery/DiscoveryView';
import { ProfileView } from '../features/profile/ProfileView';
import { SettingsView } from '../features/settings/SettingsView';
import { useAppStore } from '../store/app-store';
import { useArchiveStore, useChatActivityStore, useWalletStore } from '../store/archive-store';
import { useMrOneHookProStore } from '../store/mr-onehook-pro-store';
import { sdkClient } from '../api/sdk-client';
import { StateApi } from '../api/state';
import { ProfileApi } from '../api/profile';
import { IdentityApi } from '../api/identity';
import { LivenessApi } from '../api/liveness';
import { MatchingApi } from '../api/matching';
import { PreferencesApi } from '../api/preferences';
import { ChatApi, ChatMessagingApi } from '../api/chat';
import { LiveLocationApi } from '../api/live-location';
import { DistanceApi, PartnerRestrictionsApi, TraditionApi } from '../api/rest';
import { mrOneHookClient } from '../api/external-sdk-clients';
import * as cognitoMod from '../lib/cognito-auth';
import { resetSessionEndedForTests } from '../lib/session-ended';
import { ChatEncryptionManager, resetSharedEncryptionState } from '../lib/chat-encryption';
import {
  HookOrigin,
  MatchingMode,
  MatchingProfileStatus,
  SubscriptionTier,
  UserState,
  UnarchiveRequestState,
  type ChatProfile,
  type DiscoveryCandidate,
  type MatchingProfile,
  type UserProfile,
  type UserStateSnapshot,
} from '../types';

vi.mock('../hooks/use-app-notifications', () => ({ useAppNotifications: () => undefined }));
vi.mock('../hooks/use-session-ended', () => ({ useSessionEnded: () => undefined }));
vi.mock('../hooks/use-delivery-receipts', () => ({ useDeliveryReceipts: () => undefined }));
vi.mock('../hooks/use-history-unlock', () => ({
  useHistoryUnlock: () => ({ passkeyToUpdate: null, dismissPasskeyUpdate: () => {} }),
}));
vi.mock('../hooks/use-view-pass-refreshers', () => ({ useViewPassRefreshers: () => undefined }));
vi.mock('../hooks/use-user-location', () => ({ useUserLocation: () => ({ coords: { lat: 19.07, lng: 72.87 } }) }));
vi.mock('../app/CallProvider', () => ({
  CallProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useCall: () => ({ active: false, activeMatchId: null, startCall: vi.fn(), historyNonce: 0 }),
}));
vi.mock('../components/chat/KeyRecoveryResponder', () => ({ KeyRecoveryResponder: () => null }));
vi.mock('../components/chat/PasskeyUpdatePrompt', () => ({ PasskeyUpdatePrompt: () => null }));
vi.mock('../components/profile/FaceLivenessInner', () => ({ default: () => null }));

const HERE = dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string) => readFileSync(resolve(HERE, '..', rel), 'utf8');

function installPolyfills() {
  if (typeof window !== 'undefined' && typeof window.localStorage?.setItem !== 'function') {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
  }
  if (typeof globalThis.CSS === 'undefined') {
    (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = {
      escape: (s: string) => s,
    };
  } else if (typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS.escape = (s: string) => s;
  }
}

function makeChatProfile(): ChatProfile {
  return {
    userId: 'u1',
    displayName: 'Asha',
    birthDetails: { date: '1996-05-10' },
    age: 29,
    avatarKey: 'p1.jpg',
  };
}

function makeMatchingProfile(): MatchingProfile {
  return {
    userId: 'u1',
    status: MatchingProfileStatus.ACTIVE,
    bio: 'Always up for coffee',
    gender: 'FEMALE',
    interestedIn: ['MALE'],
    pictures: ['p1.jpg', 'p2.jpg', 'p3.jpg'],
    prompts: [],
    moderationStatus: 'APPROVED',
  };
}

function makeUser(over: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u1',
    userId: 'u1',
    name: 'Asha',
    displayName: 'Asha',
    photos: ['p1.jpg'],
    pictures: ['p1.jpg'],
    age: 29,
    birthDetails: { date: '1996-05-10' },
    birthDateOnFile: true,
    bio: 'Architect & reader',
    ...over,
  };
}

function makeState(over: Partial<UserStateSnapshot> = {}): UserStateSnapshot {
  return {
    userId: 'u1',
    state: UserState.AVAILABLE,
    activeConnections: 0,
    subscriptionTier: SubscriptionTier.MUST,
    hooks: [],
    effectiveCapacity: 1,
    discoveryPaused: false,
    matching: { status: MatchingMode.ON, generation: 1 },
    selectionRequired: false,
    matchingTabHidden: false,
    ...over,
  };
}

function wrap(node: ReactNode) {
  return (
    <MemoryRouter initialEntries={['/app']}>
      <ToastProvider>{node}</ToastProvider>
    </MemoryRouter>
  );
}

describe('E2E Verification of all 4 user goals', () => {
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    MotionGlobalConfig.skipAnimations = true;
    installPolyfills();
  });

  beforeEach(() => {
    vi.spyOn(sdkClient, 'getMatchingControls').mockResolvedValue({
      enabled: false, paused: false, unmatchAtExpiry: false, serverTime: 1,
    } as never);
    window.localStorage.clear();
    useArchiveStore.setState({ list: null, loading: false });
    useWalletStore.setState({ wallet: null, loading: false, boosting: false });
    useChatActivityStore.setState({ unreadMatchIds: new Set(), hasNewActivity: false });
    useMrOneHookProStore.setState({
      userId: 'u1',
      sheetOpen: false,
      status: {
        plan: MrOneHookPlan.FREE,
        source: 'NONE',
        canPurchase: true,
        offers: [{ billingPeriod: 'MONTHLY', priceMinor: 79900, currency: 'INR' }],
        notices: [],
        limits: { maxSessions: 1, dailyMessages: 10, attachmentsAllowed: false, maxAttachmentsPerMessage: 3, maxAttachmentBytes: 5_242_880 },
      },
      availability: 'ready',
    });

    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      getCurrentUser: vi.fn().mockResolvedValue({ username: 'u1', email: 'asha@onehook.club', sub: 'u1' }),
      listWebAuthnCredentials: vi.fn().mockResolvedValue([]),
      getUserDetails: vi.fn().mockResolvedValue({ attributes: { email: 'asha@onehook.club' }, isVerified: true }),
      refreshAccessToken: vi.fn().mockResolvedValue(undefined),
    } as never);

    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1', email: 'asha@onehook.club' } as never);
    vi.spyOn(IdentityApi, 'listMyInvites').mockResolvedValue({
      invites: [],
      allowance: { canGenerate: true, usesPerInvite: 1, validityDays: 14 },
    } as never);
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue({
      boosts: 1,
      roses: 2,
      archives: 0,
      roseDailyLimit: 2,
      products: [],
    });
    vi.spyOn(StateApi, 'listBlocks').mockResolvedValue([]);
    vi.spyOn(StateApi, 'listIncomingRequests').mockResolvedValue({
      requests: [{ requestId: 'req-1', fromUserId: 'sender-1', createdAt: 1_700_000_000, expiresAt: 1_700_600_000 }],
    } as never);
    vi.spyOn(StateApi, 'listOutgoingRequests').mockResolvedValue({ requests: [] });
    vi.spyOn(StateApi, 'listArchives').mockResolvedValue({
      archives: [],
      allowance: { planIncluded: 1, planUsed: 0, purchased: 0, includedLeft: 1, includedPerRefill: 0 },
    } as never);
    vi.spyOn(TraditionApi, 'get').mockResolvedValue({ traditions: [] });
    vi.spyOn(MatchingApi, 'pendingLikeCount').mockResolvedValue({ received: 1, sent: 0 });
    vi.spyOn(MatchingApi, 'getReceivedLikes').mockResolvedValue({
      likes: [{ fromUserId: 'liker-1', likedAt: 1_700_000_000, kind: 'LIKE', targetType: 'BIO' }] as never,
      count: 1,
    });
    vi.spyOn(MatchingApi, 'rosesRemaining').mockResolvedValue({ remaining: 2, dailyLimit: 2, total: 2, walletRoses: 0 } as never);
    vi.spyOn(MatchingApi, 'discover').mockResolvedValue({
      candidates: [{ id: 'cand-1', userId: 'cand-1', name: 'Kabir', age: 30, pictures: ['k.jpg'], bio: 'Maker', interests: [] }],
    } as never);
    vi.spyOn(PreferencesApi, 'activation').mockResolvedValue({ status: 'READY', generation: 1, discoveryAvailable: true } as never);
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({
      userId: 'u1',
      maxDistanceKm: 40,
      minAge: 24,
      maxAge: 36,
      hidePastHooks: false,
      traditions: [],
    } as never);
    vi.spyOn(PreferencesApi, 'upsert').mockResolvedValue({} as never);
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValue({
      chat: makeChatProfile(),
      matching: makeMatchingProfile(),
    } as never);
    vi.spyOn(ProfileApi, 'getChat').mockResolvedValue({ userId: 'peer-1', displayName: 'Riya', age: 27 } as never);
    vi.spyOn(ProfileApi, 'getMatching').mockImplementation(async (id: string) =>
      id === 'cand-1'
        ? ({ userId: 'cand-1', displayName: 'Kabir', age: 30, bio: 'Maker', pictures: ['k.jpg'] } as never)
        : ({ userId: id, displayName: 'Mira', age: 28, bio: 'Painter', pictures: [] } as never)
    );
    vi.spyOn(DistanceApi, 'get').mockResolvedValue({ distanceKm: 3 } as never);
    vi.spyOn(LivenessApi, 'getStatus').mockResolvedValue({ status: 'NONE' } as never);
    vi.spyOn(ChatApi, 'getHistoryState').mockResolvedValue({ epoch: 1, hasRecovery: false } as never);
    vi.spyOn(PartnerRestrictionsApi, 'get').mockResolvedValue({
      screenshotBlock: false,
      askMrOneHookAllowed: true,
    } as never);
    vi.spyOn(LiveLocationApi, 'getLiveLocations').mockResolvedValue([]);
    vi.spyOn(LiveLocationApi, 'subscribe').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'getMessages').mockResolvedValue([]);
    vi.spyOn(ChatMessagingApi, 'getStarredMessages').mockResolvedValue([]);
    vi.spyOn(ChatMessagingApi, 'subscribeToNewMessages').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToStatusUpdates').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToDeletions').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToReactions').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToTyping').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToPresence').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToScreenshots').mockReturnValue(() => {});
    vi.spyOn(ChatMessagingApi, 'updatePresence').mockResolvedValue(undefined);
    vi.spyOn(ChatEncryptionManager.prototype, 'initialize').mockResolvedValue(undefined as never);
    vi.spyOn(ChatEncryptionManager.prototype, 'ensureSession').mockResolvedValue(undefined as never);
    vi.spyOn(mrOneHookClient, 'listChatSessions').mockResolvedValue({ sessions: [] } as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetSharedEncryptionState();
    resetSessionEndedForTests();
    useAppStore.setState({ currentUser: null, userState: null });
  });

  it('Goal 1: MUST & SUPER users see Discovery sneak peek (clicking anything shows Upgrade to Infinity on web) without fetching candidates, while Infinity uses live Discovery and MUST/SUPER retain Likes, Hook Requests & Archive Requests', async () => {
    const discoverSpy = vi.spyOn(MatchingApi, 'discover');
    const rosesSpy = vi.spyOn(MatchingApi, 'rosesRemaining');

    for (const tier of [SubscriptionTier.MUST, SubscriptionTier.SUPER]) {
      const state = makeState({
        subscriptionTier: tier,
        matching: { status: MatchingMode.ON, generation: 1 },
        hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
        activeConnections: 1,
      });
      vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
      useAppStore.setState({ userState: state, currentUser: makeUser() });

      render(wrap(<AppContent />));

      // Opens on Chat by default and never fetches live discovery candidates.
      await screen.findByPlaceholderText('Encrypted message');
      expect(discoverSpy).not.toHaveBeenCalled();

      // Discover tab IS shown (for the sneak peek) on Desktop & Mobile without fetching live candidates.
      const discoverBtns = screen.getAllByRole('button', { name: 'Discover' });
      expect(discoverBtns).toHaveLength(2);
      expect(screen.queryByRole('button', { name: /^(Home|Reels|Search|Create)$/ })).toBeNull();

      // Opening Discover renders the Discovery sneak peek with zero /matching/discover calls.
      fireEvent.click(discoverBtns[0]);
      await screen.findByTestId('discovery-sneak-peek');
      expect(screen.getByText('Discovery sneak peek')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'How Mr.OneHook works' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'How OneHook chat works' })).toBeNull();
      expect(screen.getByText('Ananya')).toBeTruthy();
      expect(discoverSpy).not.toHaveBeenCalled();

      // Clicking controls/card inside Discovery sneak peek displays Upgrade to Infinity on web.
      const sneakPeekTargets = [
        () => screen.getByRole('button', { name: 'Discovery preferences' }),
        () => screen.getByRole('button', { name: 'Boost profile' }),
        () => screen.getByRole('tab', { name: /Mr\. OneHook picks/i }),
        () => screen.getByText('Pass'),
        () => screen.getByTestId('discovery-sneak-peek-card'),
      ];
      for (const getTarget of sneakPeekTargets) {
        fireEvent.click(getTarget());
        expect(await screen.findByRole('heading', { name: /Upgrade to Infinity to use discovery on the web/i })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        expect(screen.queryByRole('heading', { name: /Upgrade to Infinity to use discovery on the web/i })).toBeNull();
      }

      // Clicking Compare plans inside the upgrade prompt opens MembershipCompareModal.
      fireEvent.click(screen.getByRole('button', { name: 'Upgrade' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Compare plans' }));
      expect(await screen.findByRole('heading', { name: /OneHook Plans/i })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Close membership comparison' }));

      // Likes nav is visible on web (desktop & mobile) and renders LikesYouView.
      const likesButtons = screen.getAllByRole('button', { name: /^Likes/i });
      expect(likesButtons.length).toBeGreaterThanOrEqual(2);
      const likesSpy = vi.spyOn(MatchingApi, 'getReceivedLikes');
      fireEvent.click(likesButtons[0]);
      await screen.findByLabelText('Sort likes');
      await waitFor(() => expect(likesSpy).toHaveBeenCalled());

      // Hook requests & Archive requests remain reachable in Chat.
      fireEvent.click(screen.getAllByRole('button', { name: 'Messages' })[0]);
      const hookReqBtn = await screen.findByRole('button', { name: /Hook requests/i });
      fireEvent.click(hookReqBtn);
      expect(await screen.findByRole('dialog', { name: 'Requests' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Close requests' }));

      fireEvent.click(screen.getByRole('button', { name: /Open conversation picker/i }));
      const archivedBtn = await screen.findByRole('button', { name: /Archived chats/i });
      fireEvent.click(archivedBtn);
      expect(await screen.findByRole('dialog', { name: /Archived chats/i })).toBeTruthy();

      cleanup();
    }

    // MUST/SUPER with matching OFF also gets the Discover sneak-peek tab (without Enable matching or live API calls).
    const mustOffState = makeState({
      subscriptionTier: SubscriptionTier.MUST,
      matching: { status: MatchingMode.OFF, generation: 1 },
      matchingTabHidden: false,
    });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(mustOffState);
    useAppStore.setState({ userState: mustOffState, currentUser: makeUser({ matchingStatus: undefined }) });
    render(wrap(<AppContent />));
    await screen.findByRole('button', { name: /Mr\.OneHook.*Open conversation picker/i });
    const offDiscoverBtn = screen.getAllByRole('button', { name: 'Discover' })[0];
    fireEvent.click(offDiscoverBtn);
    await screen.findByTestId('discovery-sneak-peek');
    fireEvent.click(screen.getByTestId('discovery-sneak-peek-card'));
    expect(await screen.findByRole('heading', { name: /Upgrade to Infinity to use discovery on the web/i })).toBeTruthy();
    expect(screen.queryByText(/Enable matching/i)).toBeNull();
    expect(discoverSpy).not.toHaveBeenCalled();
    expect(rosesSpy).not.toHaveBeenCalled();
    cleanup();

    // Infinity tier DOES see Discovery and fetches candidates.
    const infinityState = makeState({
      subscriptionTier: SubscriptionTier.INFINITY,
      matching: { status: MatchingMode.ON, generation: 1 },
    });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(infinityState);
    useAppStore.setState({ userState: infinityState, currentUser: makeUser() });

    render(wrap(<AppContent />));
    await waitFor(() => expect(discoverSpy).toHaveBeenCalled());
    expect(screen.getAllByRole('button', { name: 'Discover' }).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Kabir/i)).toBeTruthy();
  });

  it('combines likes and pending requests on both hearts and clears the badge on refresh', async () => {
    const state = makeState({
      subscriptionTier: SubscriptionTier.INFINITY,
      pending: { hookRequestsIn: 2, hookRequestsOut: 7, archiveRequestsIn: 1, archiveRequestsOut: 1 },
    });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    await screen.findByText(/Kabir/i);
    const hearts = screen.getAllByRole('button', { name: 'Likes' });
    expect(hearts).toHaveLength(2);
    await waitFor(() => {
      for (const heart of hearts) {
        expect(heart.getAttribute('aria-description')).toBe('1 pending like, 4 pending requests');
        expect(within(heart).getByText('5')).toBeTruthy();
      }
    });
    expect(screen.queryByRole('button', { name: /pending requests/i })).toBeNull();
    fireEvent.click(hearts[0]);
    const refresh = await screen.findByRole('button', { name: 'Refresh likes and requests' });
    expect(refresh.closest('header')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resume requests, 1 received, 1 of 1 sent/ })).toBeTruthy();
    vi.mocked(StateApi.getUserState).mockResolvedValue({ ...state, pending: undefined });
    vi.mocked(MatchingApi.pendingLikeCount).mockResolvedValue({ received: 0, sent: 4 });
    fireEvent.click(refresh);
    await waitFor(() => {
      for (const heart of screen.getAllByRole('button', { name: 'Likes' })) {
        expect(heart.getAttribute('aria-description')).toBeNull();
        expect(heart.textContent).toBe('Likes');
      }
    });
  });

  it('refreshes Likes, Hook requests, resume requests and both badges from one header click', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    await screen.findByText(/Kabir/i);
    fireEvent.click(screen.getAllByRole('button', { name: 'Likes' })[0]);
    await screen.findByLabelText('Sort likes');
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh likes and requests' });
    expect(button().closest('header')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hook requests, 0 received, 0 of 1 sent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resume requests, 0 received, 0 of 1 sent/ })).toBeTruthy();

    const feed = vi.mocked(MatchingApi.getReceivedLikes).mockClear().mockResolvedValue({
      count: 2,
      likes: ['Kayaking', 'Coffee'].map((comment, id) => ({
        fromUserId: 'new-' + id, comment, likeTargetType: 'BIO', likeTargetRef: null, createdAt: new Date().toISOString(),
      })),
    });
    const badge = vi.mocked(MatchingApi.pendingLikeCount).mockClear().mockResolvedValue({ received: 2, sent: 0 });
    const member = vi.mocked(StateApi.getUserState).mockClear().mockResolvedValue({
      ...state, pending: { hookRequestsIn: 3, hookRequestsOut: 1, archiveRequestsIn: 1, archiveRequestsOut: 1 },
    });
    const archive = {
      archives: [UnarchiveRequestState.RECEIVED, UnarchiveRequestState.SENT].map((requestState, i) => ({
        matchId: 'arch-' + i, peerId: 'p' + i, archivedAt: 100, expiresAt: 1_900_000_000, requestState,
        isArchiver: i === 1, canRequest: false, extensionCount: 0, myPlanHolds: 0, canExtend: false,
      })),
      allowance: { planIncluded: 1, planUsed: 0, purchased: 0, includedLeft: 1, includedPerRefill: 1 },
    };
    let resolveArchives!: (value: typeof archive) => void;
    const delayed = new Promise<typeof archive>(resolve => { resolveArchives = resolve; });
    const list = vi.mocked(StateApi.listArchives).mockClear().mockReturnValueOnce(delayed);
    const version = useAppStore.getState().requestsVersion;
    fireEvent.click(button());
    await screen.findByText(/Kayaking/);
    expect(screen.getByText(/Coffee/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hook requests, 3 received, 1 of 1 sent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resume requests, 1 received, 1 of 1 sent/ })).toBeTruthy();
    expect(screen.getAllByText('1/1 sent')).toHaveLength(2);
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    await act(async () => resolveArchives(archive));
    expect(button().disabled).toBe(false);
    for (const read of [feed, badge, member, list]) expect(read).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().requestsVersion).toBe(version + 1);
    expect(useArchiveStore.getState().list?.archives).toHaveLength(2);
    for (const heart of screen.getAllByRole('button', { name: 'Likes' })) {
      expect(within(heart).getByText('7')).toBeTruthy();
    }

    // If refreshing the archive list fails, its last rows cannot undo a fresh zero from State.
    member.mockResolvedValue({ ...state, pending: {
      hookRequestsIn: 0, hookRequestsOut: 0, archiveRequestsIn: 0, archiveRequestsOut: 0,
    } });
    list.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(button());
    await screen.findByText(/Couldn’t refresh archived chats/);
    expect(screen.getAllByText('0/1 sent')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Resume requests, 0 received, 0 of 1 sent/ })).toBeTruthy();
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(screen.queryByText(/Couldn’t refresh archived chats/)).toBeNull();
  });

  it('syncs sent counts after sending and withdrawing without adding to the Likes badge', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    const member = vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    const list = vi.mocked(StateApi.listOutgoingRequests);
    const receipt = { requestId: 'sent-1', toUsername: 'priya', createdAt: 1_700_000_000, expiresAt: 0 };
    vi.spyOn(StateApi, 'sendHookRequest').mockImplementation(async () => {
      list.mockResolvedValue({ requests: [receipt] });
      member.mockResolvedValue({ ...state, pending: {
        hookRequestsIn: 0, hookRequestsOut: 1, archiveRequestsIn: 0, archiveRequestsOut: 0,
      } });
    });
    vi.spyOn(StateApi, 'cancelHookRequest').mockImplementation(async () => {
      list.mockResolvedValue({ requests: [] });
      member.mockResolvedValue(state);
    });
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    await screen.findByText(/Kabir/i);
    const likes = () => screen.getAllByRole('button', { name: 'Likes' })[0];
    fireEvent.click(screen.getAllByRole('button', { name: 'Messages' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Add someone by username' }));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'priya' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(useAppStore.getState().userState?.pending?.hookRequestsOut).toBe(1));
    fireEvent.click(likes());
    expect(await screen.findByText('1/1 sent')).toBeTruthy();
    // The outgoing State count can render before Matching returns the received-like count.
    await waitFor(() => expect(within(likes()).getByText('1')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Hook requests, 0 received, 1 of 1 sent' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw request to @priya' }));
    await waitFor(() => expect(useAppStore.getState().userState?.pending).toBeUndefined());
    fireEvent.click(screen.getByRole('button', { name: 'Close requests' }));
    fireEvent.click(likes());
    expect(await screen.findAllByText('0/1 sent')).toHaveLength(2);
  });

  it('invalidates both directions of a mounted Hook inbox on Likes refresh', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    function RequestReader() {
      const { incoming, outgoing } = useHookRequests();
      return <output>{incoming.length} incoming, {outgoing.length} outgoing</output>;
    }
    render(wrap(<><AppContent /><RequestReader /></>));
    await screen.findByText('1 incoming, 0 outgoing');
    await screen.findByText(/Kabir/i);
    fireEvent.click(screen.getAllByRole('button', { name: 'Likes' })[0]);
    await screen.findByLabelText('Sort likes');
    const received = vi.mocked(StateApi.listIncomingRequests).mockClear().mockResolvedValue({ requests: [] });
    const sent = vi.mocked(StateApi.listOutgoingRequests).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh likes and requests' }));
    await screen.findByText('0 incoming, 0 outgoing');
    expect(received).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('keeps the deck closed across delayed hydration and a failed refresh until a same-generation retry', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    const enable = vi.spyOn(StateApi, 'enableMatching');
    const activation = vi.mocked(PreferencesApi.activation);
    activation.mockResolvedValueOnce({ status: 'PREPARING', generation: 1, discoveryAvailable: false } as never)
      .mockRejectedValueOnce({ status: 503 });
    useAppStore.setState({ currentUser: makeUser(), userState: state });
    render(wrap(<AppContent />));
    expect(await screen.findByText(/getting your matches ready/i)).toBeTruthy();
    const retry = await screen.findByRole('button', { name: 'Check again' }, { timeout: 3500 });
    expect(MatchingApi.discover).not.toHaveBeenCalled();
    expect(MatchingApi.pendingLikeCount).not.toHaveBeenCalled();
    expect(PreferencesApi.get).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(await screen.findByText(/Kabir/i)).toBeTruthy();
    expect(enable).not.toHaveBeenCalled();
    expect(MatchingApi.discover).toHaveBeenCalledTimes(1);
  });

  it('invalidates READY after a deck refusal even when the refreshed State still says ON', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    vi.mocked(MatchingApi.discover).mockRejectedValueOnce({ status: 403, code: 'DISCOVERY_PAUSED' });
    useAppStore.setState({ currentUser: makeUser(), userState: state });
    render(wrap(<AppContent />));
    const retry = await screen.findByRole('button', { name: 'Check again' });
    expect(MatchingApi.discover).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Kabir/i)).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText(/Kabir/i)).toBeTruthy();
    expect(PreferencesApi.activation).toHaveBeenCalledTimes(2);
  });

  it('records matching activity only on an intentional visit and hides both surfaces while paused', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    const controls = { enabled:true, serverTime:10, paused:false, unmatchAtExpiry:false };
    const read = vi.spyOn(sdkClient,'getMatchingControls').mockResolvedValue(controls as never);
    const register = vi.spyOn(sdkClient,'updateMatchingControls').mockResolvedValue(controls as never);
    const activity = vi.spyOn(PreferencesApi,'recordActivity').mockResolvedValue({} as never);
    vi.spyOn(StateApi,'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState:state, currentUser:makeUser() });
    render(wrap(<AppContent />));
    const mobile = within(await screen.findByRole('navigation', { name:'Mobile Navigation' }));
    await screen.findByRole('button',{name:'Pass'});
    expect(register).toHaveBeenCalledWith({supportsCommitment:true});
    expect(activity).not.toHaveBeenCalled();
    fireEvent.click(mobile.getByRole('button',{name:'Likes'}));
    await screen.findByLabelText('Sort likes');
    expect(activity).toHaveBeenCalledWith(state.userId,'LIKES');
    read.mockResolvedValue({...controls,paused:true} as never);
    fireEvent(window,new Event('focus'));
    await screen.findByText('Matching is paused');
    fireEvent.click(mobile.getByRole('button',{name:'Discover'}));
    expect(screen.queryByRole('button',{name:'Pass'})).toBeNull();
    expect(screen.getByText('Hook requests')).toBeTruthy();
    expect(activity).toHaveBeenCalledOnce();
  });

  it('keeps a reserved connection distinct from a current hook in both tabs', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY, unarchiveReserved: true });
    const controls = { enabled: true, reservedArchiveId: 'archive-1', serverTime: 10, paused: false, unmatchAtExpiry: false };
    vi.spyOn(sdkClient, 'getMatchingControls').mockResolvedValue(controls as never);
    vi.spyOn(sdkClient, 'updateMatchingControls').mockResolvedValue(controls as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    await screen.findByText('Waiting to unarchive');
    const mobile = within(screen.getByRole('navigation', { name: 'Mobile Navigation' }));
    fireEvent.click(mobile.getByRole('button', { name: 'Likes' }));
    expect(screen.getByText('Waiting to unarchive')).toBeTruthy();
    expect(screen.queryByText('You are hooked')).toBeNull();
    expect(screen.queryByLabelText('Sort likes')).toBeNull();
  });

  it.each([true, false])('locks Discover and Likes for a hook (matching controls enabled: %s)', async (enabled) => {
    const state = makeState({
      subscriptionTier: SubscriptionTier.INFINITY, state: UserState.HOOKED,
      hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
      activeConnections: 1, discoveryPaused: !enabled,
    });
    if (enabled) {
      const controls = { enabled, activeMatchId: 'match-1', serverTime: 10, paused: false, unmatchAtExpiry: false };
      vi.spyOn(sdkClient, 'getMatchingControls').mockResolvedValue(controls as never);
      vi.spyOn(sdkClient, 'updateMatchingControls').mockResolvedValue(controls as never);
    }
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    const title = await screen.findByRole('heading', { name: 'You are hooked' });
    expect(title.parentElement?.querySelector('.lucide-lock')).toBeTruthy();
    expect(screen.getByText(/Discovery is paused while you’re hooked/)).toBeTruthy();
    expect(screen.queryByText('Hook requests')).toBeNull();
    expect(screen.queryByText('Get Mr OneHook Pro')).toBeNull();
    expect(screen.getByRole('button', { name: 'How Mr.OneHook works' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'How OneHook chat works' })).toBeTruthy();
    expect(MatchingApi.discover).not.toHaveBeenCalled();
    const mobile = within(screen.getByRole('navigation', { name: 'Mobile Navigation' }));
    fireEvent.click(mobile.getByRole('button', { name: 'Likes' }));
    expect(await screen.findByText(/Likes are hidden while you’re hooked/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'You are hooked' }).parentElement?.querySelector('.lucide-lock')).toBeTruthy();
    expect(screen.queryByLabelText('Sort likes')).toBeNull();
    expect(screen.queryByText('Hook requests')).toBeNull();
    expect(screen.queryByText('Get Mr OneHook Pro')).toBeNull();
    expect(screen.getByRole('button', { name: 'How Mr.OneHook works' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'How OneHook chat works' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Chat' }));
    expect(await screen.findByPlaceholderText('Encrypted message')).toBeTruthy();
  });

  it('shows the same tours and eligible Pro offer on both hooked tabs with matching controls', async () => {
    const state = makeState({
      subscriptionTier: SubscriptionTier.SUPER, state: UserState.HOOKED,
      hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
      activeConnections: 1, discoveryPaused: true,
    });
    const controls = { enabled: true, activeMatchId: 'match-1', serverTime: 10, paused: false, unmatchAtExpiry: false };
    vi.spyOn(sdkClient, 'getMatchingControls').mockResolvedValue(controls as never);
    vi.spyOn(sdkClient, 'updateMatchingControls').mockResolvedValue(controls as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    const free = useMrOneHookProStore.getState().status!;
    vi.spyOn(mrOneHookClient, 'getMrOneHookPro').mockResolvedValue({ ...free, $metadata: {} } as never);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    const mobile = within(await screen.findByRole('navigation', { name: 'Mobile Navigation' }));
    for (const tab of ['Discover', 'Likes']) {
      fireEvent.click(mobile.getByRole('button', { name: tab }));
      const panel = within(await screen.findByRole('region', { name: 'You are hooked' }));
      expect(panel.queryByText('Hook requests')).toBeNull();
      expect(panel.getByRole('button', { name: 'Get Mr OneHook Pro' })).toBeTruthy();
      expect(panel.getByRole('button', { name: 'Go to Chat' })).toBeTruthy();
      const assistant = tab === 'Discover';
      fireEvent.click(panel.getByRole('button', { name: assistant ? 'How Mr.OneHook works' : 'How OneHook chat works' }));
      const tour = within(await screen.findByRole('dialog', { name: assistant ? 'Meet Mr.OneHook' : 'Real conversations, unhurried' }));
      fireEvent.click(tour.getByLabelText('Close walkthrough'));
    }
    act(() => useMrOneHookProStore.setState({ status: { ...free, plan: MrOneHookPlan.PRO, source: 'SUBSCRIPTION' } }));
    expect(screen.queryByText('Get Mr OneHook Pro')).toBeNull();
    expect(screen.getByRole('button', { name: 'How Mr.OneHook works' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'How OneHook chat works' })).toBeTruthy();
  });

  it.each([SubscriptionTier.MUST, SubscriptionTier.SUPER])('offers Pro instead of the Infinity preview when hooked on %s', async (subscriptionTier) => {
    const state = makeState({
      subscriptionTier,
      state: UserState.HOOKED,
      hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
      activeConnections: 1,
      discoveryPaused: true,
    });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    const free = useMrOneHookProStore.getState().status!;
    vi.spyOn(mrOneHookClient, 'getMrOneHookPro').mockResolvedValue({ ...free, $metadata: {} } as never);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Discover' }))[0]);
    const dialog = within(await screen.findByRole('dialog', { name: 'You are hooked' }));
    expect(screen.queryByTestId('discovery-sneak-peek')).toBeNull();
    expect(dialog.getByRole('button', { name: 'How Mr.OneHook works' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'How OneHook chat works' })).toBeTruthy();
    expect(MatchingApi.discover).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Get Mr OneHook Pro' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Mr OneHook Pro' }));
    expect(sheet.getByRole('button', { name: /Buy .*month/ })).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
    act(() => useMrOneHookProStore.setState({ status: { ...free, plan: MrOneHookPlan.PRO, source: 'SUBSCRIPTION' } }));
    expect(dialog.queryByText('Get Mr OneHook Pro')).toBeNull();
    expect(dialog.getByRole('button', { name: 'How Mr.OneHook works' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'How OneHook chat works' })).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Go to Chat' }));
    expect(await screen.findByPlaceholderText('Encrypted message')).toBeTruthy();
  });

  it('opens both hooked stories with Infinity and without a Pro service, and routes each to the right chat', async () => {
    const state = makeState({
      subscriptionTier: SubscriptionTier.INFINITY,
      state: UserState.HOOKED,
      hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.REQUEST, hookedAt: 1_700_000_000, suspended: false }],
      activeConnections: 1,
      discoveryPaused: true,
    });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    useMrOneHookProStore.setState({ status: { ...useMrOneHookProStore.getState().status!, plan: MrOneHookPlan.PRO, source: 'MEMBERSHIP' } });
    render(wrap(<AppContent />));

    const hooked = within(await screen.findByRole('dialog', { name: 'You are hooked' }));
    expect(hooked.queryByText('Get Mr OneHook Pro')).toBeNull();
    fireEvent.click(hooked.getByRole('button', { name: 'How Mr.OneHook works' }));
    const assistant = within(await screen.findByRole('dialog', { name: 'Meet Mr.OneHook' }));
    fireEvent.click(assistant.getByLabelText('Pause walkthrough'));
    fireEvent.click(assistant.getByText('Next'));
    expect(assistant.getByText('Get another perspective')).toBeTruthy();
    fireEvent.click(assistant.getByLabelText('Close walkthrough'));
    fireEvent.click(hooked.getByRole('button', { name: 'How Mr.OneHook works' }));
    const reopened = within(await screen.findByRole('dialog', { name: 'Meet Mr.OneHook' }));
    for (let i = 0; i < 3; i++) fireEvent.click(reopened.getByText('Next'));
    fireEvent.click(reopened.getByText('Open Mr.OneHook'));
    expect(await screen.findByPlaceholderText('Ask Mr.OneHook…')).toBeTruthy();

    act(() => useMrOneHookProStore.setState({ availability: 'off', status: null }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Discover' })[0]);
    const back = within(await screen.findByRole('dialog', { name: 'You are hooked' }));
    expect(back.getByRole('button', { name: 'How Mr.OneHook works' })).toBeTruthy();
    fireEvent.click(back.getByRole('button', { name: 'How OneHook chat works' }));
    const chat = within(await screen.findByRole('dialog', { name: 'Real conversations, unhurried' }));
    for (let i = 0; i < 3; i++) fireEvent.click(chat.getByText('Next'));
    fireEvent.click(chat.getByText('Go to Chat'));
    expect(await screen.findByPlaceholderText('Encrypted message')).toBeTruthy();
    expect(MatchingApi.discover).not.toHaveBeenCalled();
  });

  it('keeps a pending unarchive request separate from the hooked Pro offer', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY, unarchiveReserved: true, discoveryPaused: true });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    render(wrap(<AppContent />));
    const dialog = within(await screen.findByRole('dialog', { name: 'Waiting to Unarchive' }));
    expect(dialog.queryByText('Get Mr OneHook Pro')).toBeNull();
    expect(dialog.queryByRole('button', { name: 'How Mr.OneHook works' })).toBeNull();
    expect(dialog.queryByRole('button', { name: 'How OneHook chat works' })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Go to Chat' })).toBeTruthy();
  });

  it('only advances after a successful pass and keeps the deck when switching tabs', async () => {
    const state = makeState({ subscriptionTier: SubscriptionTier.INFINITY });
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(state);
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    const pass = vi.spyOn(MatchingApi, 'pass')
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce({ status: 'OK', matched: false });
    render(wrap(<AppContent />));
    const mobile = within(await screen.findByRole('navigation', { name: 'Mobile Navigation' }));
    const passButton = await screen.findByRole('button', { name: 'Pass' });
    fireEvent.click(passButton);
    await screen.findByText(/couldn't send that just now/i);
    expect(screen.getByText('Kabir')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Undo last pass' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(passButton);
    await screen.findByText(/caught up/i);
    expect(pass).toHaveBeenCalledTimes(2);
    fireEvent.click(mobile.getByRole('button', { name: 'Likes' }));
    await screen.findByLabelText('Sort likes');
    fireEvent.click(mobile.getByRole('button', { name: 'Discover' }));
    await screen.findByText(/caught up/i);
    expect(screen.queryByText('Kabir')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo last pass' }));
    expect(await screen.findByText('Kabir')).toBeTruthy();
  });

  it('Goal 1 defense-in-depth: direct DiscoveryView render shows sneak peek for MUST/SUPER with zero live calls and upgrade-on-click', async () => {
    const rosesSpy = vi.spyOn(MatchingApi, 'rosesRemaining');
    const pendingSpy = vi.spyOn(MatchingApi, 'pendingLikeCount');
    useAppStore.setState({ userState: makeState({ subscriptionTier: SubscriptionTier.MUST }) });
    render(
      wrap(
        <DiscoveryView
          candidate={{ id: 'c1', userId: 'c1', name: 'Hidden', age: 29, pictures: [], interests: [] } as unknown as DiscoveryCandidate}
          loading={false}
          error={null}
          onRetry={() => {}}
          onPass={async () => {}}
          onLike={async () => {}}
        />
      )
    );
    expect(screen.queryByText('Hidden')).toBeNull();
    expect(screen.getByTestId('discovery-sneak-peek')).toBeTruthy();
    expect(rosesSpy).not.toHaveBeenCalled();
    expect(pendingSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('discovery-sneak-peek-card'));
    expect(await screen.findByRole('heading', { name: /Upgrade to Infinity to use discovery on the web/i })).toBeTruthy();
  });

  it('shows one private outgoing receipt, supports withdrawal and does not disclose a daily-limit failure to the recipient', async () => {
    const state = makeState({ activeConnections: 0, hooks: [] });
    useAppStore.setState({ userState: state, currentUser: makeUser() });
    const outgoing = [{requestId: 'out-1',createdAt: 1_700_000_000,toUsername:'priya',expiresAt:0}];
    const list = vi.spyOn(StateApi, 'listOutgoingRequests').mockResolvedValue({ requests: outgoing });
    const send = vi.spyOn(StateApi, 'sendHookRequest').mockRejectedValue({
      $metadata: { httpStatusCode: 409 }, code: 'HOOK_REQUEST_DAILY_LIMIT', error: 'Private backend detail',
    });
    const cancel = vi.spyOn(StateApi,'cancelHookRequest').mockResolvedValue(undefined);
    render(wrap(<ChatView currentUser={makeUser()} userState={state} />));
    fireEvent.click(await screen.findByRole('button',{name:'Add someone by username'}));
    fireEvent.change(screen.getByLabelText('Username'),{target:{value:'alex'}});
    fireEvent.click(screen.getByRole('button',{name:'Send request'}));
    fireEvent.click(await screen.findByRole('button',{name:'Replace request'}));
    expect((await screen.findByRole('alert')).textContent).toMatch(/20 requests.*midnight UTC/);
    expect(send).toHaveBeenCalledWith('alex','out-1');
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.queryByText('Private backend detail')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'View requests'}));
    const receipt = await screen.findByRole('region',{name:'Last request sent'});
    expect(within(receipt).getByText('@priya')).toBeTruthy();
    expect(receipt.textContent).not.toMatch(/pending|declined|delivered|expires|withdraw all/i);
    list.mockResolvedValue({requests:[]});
    fireEvent.click(within(receipt).getByRole('button',{name:'Withdraw request to @priya'}));
    await waitFor(()=>expect(screen.queryByText('@priya')).toBeNull());
    expect(cancel).toHaveBeenCalledWith('out-1');
  });

  it('pages the incoming list, keeps the server order and only reads newly unlocked profiles', async () => {
    const state = makeState({activeConnections:0,hooks:[]});
    useAppStore.setState({ userState:state,currentUser:makeUser() });
    const item = (n:number) => ({requestId:'r'+n,fromUserId:'peer'+n,createdAt:n,expiresAt:0,locked:false});
    const firstPage = Array.from({length:25},(_,i)=>item(i+1));
    const list = vi.spyOn(StateApi,'listIncomingRequests')
      .mockResolvedValueOnce({requests:[item(41)],nextToken:'recent'})
      .mockResolvedValueOnce({requests:firstPage,nextToken:'older'})
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockResolvedValueOnce({requests:[item(25),item(41),{...item(42),locked:true}],nextToken:'last'})
      .mockResolvedValueOnce({requests:[item(43)]});
    const profiles = vi.spyOn(ProfileApi,'getChat').mockImplementation(async id=>({userId:id,displayName:id} as never));
    render(wrap(<ChatView currentUser={makeUser()} userState={state}/>));
    fireEvent.click(await screen.findByRole('button',{name:/Hook requests/i}));
    await screen.findByText('peer41');
    fireEvent.change(screen.getByLabelText('Sort requests'),{target:{value:'oldest'}});
    await screen.findByText('peer1');
    await screen.findByText('peer25');
    expect(screen.queryByText('peer41')).toBeNull();
    fireEvent.click(await screen.findByRole('button',{name:'Load more requests'}));
    await screen.findByText('Couldn’t load more requests.');
    expect(screen.getByText('peer1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Try loading more again'}));
    await screen.findByText('peer41');
    expect(screen.getAllByText('peer25')).toHaveLength(1);
    expect(profiles.mock.calls.filter(([id]) => id==='peer25')).toHaveLength(1);
    expect(profiles).not.toHaveBeenCalledWith('peer42');
    fireEvent.click(screen.getByRole('button',{name:'Load more requests'}));
    await screen.findByText('peer43');
    expect(screen.queryByRole('button',{name:'Load more requests'})).toBeNull();
    expect(list.mock.calls.map(([page])=>page)).toEqual([
      {sort:'RECENT'}, {sort:'OLDEST'}, {sort:'OLDEST',nextToken:'older'},
      {sort:'OLDEST',nextToken:'older'}, {sort:'OLDEST',nextToken:'last'},
    ]);
  });

  it('Goal 2a: All opened dashboard modals/sheets (HookRequestsSheet, ConversationPickerModal, AddByUsernameModal, MatchPreferencesDialog, CommentComposer, Share sheets) use centered flex positioning', () => {
    const { container } = render(
      wrap(
        <HookRequestsSheet
          open
          onClose={() => {}}
          incoming={[]}
          outgoing={[]}
          loading={false}
          onChanged={() => {}}
          onAccepted={() => {}}
          onBlock={() => {}}
        />
      )
    );
    const backdrop = container.querySelector('.fixed.inset-0');
    expect(backdrop?.className).toContain('items-center');
    expect(backdrop?.className).toContain('justify-center');
    expect(backdrop?.className).not.toContain('items-start');
    expect(backdrop?.className).not.toContain('pt-16');

    for (const rel of [
      'features/chat/HookRequestsSheet.tsx',
      'features/discovery/MatchPreferencesDialog.tsx',
      'features/discovery/CommentComposer.tsx',
      'components/chat/LocationShareSheet.tsx',
      'components/chat/ContactShareSheet.tsx',
    ]) {
      const src = readSrc(rel);
      expect(src, rel).toContain('items-center justify-center');
      expect(src, rel).not.toMatch(/flex (items-start|items-end sm:items-center) justify-center/);
    }
    const chatSrc = readSrc('features/chat/ChatView.tsx');
    expect(chatSrc).not.toContain('flex items-start justify-center');
    expect(chatSrc).not.toContain('md:pt-16');
  });

  it('Goal 2b E2E: Mr.OneHook chat hides Shield safety/block (no Choose wallpaper / How chat works inside safety); real Hook chat exposes Unhook, Report, Block, Report & block, and fixes Contact Info Report wiring', async () => {
    const releaseSpy = vi.spyOn(StateApi, 'releaseHook').mockResolvedValue({} as never);
    const blockSpy = vi.spyOn(StateApi, 'blockUser').mockResolvedValue({} as never);

    useAppStore.setState({
      userState: makeState({
        subscriptionTier: SubscriptionTier.INFINITY,
        matching: { status: MatchingMode.ON, generation: 1 },
        hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
        activeConnections: 1,
      }),
      currentUser: makeUser(),
    });

    // 1. Start on Mr.OneHook (activeMatchId=undefined): Shield Safety & block must NOT appear!
    render(
      wrap(
        <ChatView
          currentUser={makeUser()}
          userState={useAppStore.getState().userState!}
          activeMatchId={undefined}
        />
      )
    );

    await screen.findByPlaceholderText('Ask Mr.OneHook…');
    expect(screen.queryByRole('button', { name: /Safety and block options/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Safety and report options/i })).toBeNull();

    // Info button opens About Mr.OneHook directly; Wallpaper lives cleanly inside Chat settings (gear icon).
    fireEvent.click(screen.getByRole('button', { name: 'About Mr.OneHook' }));
    expect(await screen.findByText(/friendly AI companion/i)).toBeTruthy();
    fireEvent.click(document.querySelector('button[data-track-id="chat.profile_open"][data-track-action="dismiss"]')!);

    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    const openWallpaper = await screen.findByRole('button', { name: 'Choose wallpaper' });
    fireEvent.click(openWallpaper);
    expect(await screen.findByRole('heading', { name: 'Choose wallpaper' })).toBeTruthy();
    fireEvent.click(document.querySelector('button[data-track-id="chat.wallpaper_open"][data-track-action="dismiss"]')!);

    // 2. Switch to real Hook chat -> Shield ("Safety & block") appears with ONLY View profile, Contact info, Unhook, Report, Block, Report & block.
    fireEvent.click(screen.getByRole('button', { name: /Open conversation picker/i }));
    fireEvent.click(await screen.findByText('Riya'));
    await screen.findByPlaceholderText('Encrypted message');

    const shieldBtn = screen.getByRole('button', { name: /Safety and block options/i });
    fireEvent.click(shieldBtn);
    expect(screen.getByRole('menuitem', { name: 'View profile' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Contact info & media' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Unhook' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Report' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Block' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Report & block' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Choose wallpaper' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'How OneHook chat works' })).toBeNull();

    // Test Unhook flow -> opens LetHookGoDialog ("Let Riya go?") -> confirm Delete chat permanently calls StateApi.releaseHook.
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unhook' }));
    expect(await screen.findByText(/Let Riya go\?/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat permanently' }));
    await waitFor(() => expect(releaseSpy).toHaveBeenCalledWith('match-1', expect.anything()));

    // Re-open Riya's conversation (since hook array prop keeps match-1 until store refreshes) to test Report & block + Block + Contact info Report!
    fireEvent.click(screen.getByRole('button', { name: /Open conversation picker/i }));
    fireEvent.click(await screen.findByText('Riya'));

    // Test Report & block flow -> defaults "Also block" checkbox to checked.
    fireEvent.click(screen.getByRole('button', { name: /Safety and block options/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report & block' }));
    expect(await screen.findByText('What happened?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Harassment/i }));
    const alsoBlockCheckbox = (await screen.findByRole('checkbox', { name: /Also block this person/i })) as HTMLInputElement;
    expect(alsoBlockCheckbox.checked).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

    // Test Report (without Report & block) -> "Also block" starts unchecked even for severe category if explicitly started from Report.
    fireEvent.click(screen.getByRole('button', { name: /Safety and block options/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report' }));
    await screen.findByText('What happened?');
    fireEvent.click(screen.getByRole('button', { name: /Harassment/i }));
    const reportOnlyBox = (await screen.findByRole('checkbox', { name: /Also block this person/i })) as HTMLInputElement;
    expect(reportOnlyBox.checked).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

    // Test Contact Info Modal's "Report" button ACTUALLY opens ReportFlowDialog (never View Profile!).
    fireEvent.click(screen.getByRole('button', { name: 'Contact info' }));
    await screen.findByRole('dialog', { name: /Contact info for Riya/i });
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    expect(await screen.findByText('What happened?')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);

    // Test Block flow -> ReportBlockModal -> confirms StateApi.blockUser.
    fireEvent.click(screen.getByRole('button', { name: /Safety and block options/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block' }));
    const blockDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(blockDialog).getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(blockSpy).toHaveBeenCalledWith('peer-1', expect.anything()));
  });

  it('Goal 3: Profile omits all match preferences while Discovery opens MatchPreferencesDialog centered', async () => {
    useAppStore.setState({
      userState: makeState({ subscriptionTier: SubscriptionTier.INFINITY }),
      currentUser: makeUser({ matchingStatus: 'ACTIVE' }),
    });

    render(wrap(<ProfileView user={makeUser({ matchingStatus: 'ACTIVE' })} />));

    // Match preferences completely removed from Profile.
    expect(screen.queryByRole('slider', { name: 'Max distance' })).toBeNull();
    expect(screen.queryByText(/Min Age/i)).toBeNull();
    expect(screen.queryByText(/Max Age/i)).toBeNull();
    expect(screen.queryByTestId('hide-past-hooks')).toBeNull();
    expect(screen.queryByTestId('hide-past-hooks-locked')).toBeNull();
    expect(screen.queryByText(/Lifestyle & Match Settings/i)).toBeNull();
    expect(screen.getByText('Lifestyle & Interests')).toBeTruthy();

    cleanup();

    // Discovery hosts centered MatchPreferencesDialog when clicking the preferences button.
    render(
      wrap(
        <DiscoveryView
          candidate={{ id: 'c1', userId: 'c1', name: 'Kabir', age: 30, pictures: [], interests: [] } as unknown as DiscoveryCandidate}
          loading={false}
          error={null}
          currentUser={makeUser()}
          onRetry={() => {}}
          onPass={async () => {}}
          onLike={async () => {}}
        />
      )
    );

    fireEvent.click(screen.getByRole('button', { name: 'Discovery preferences' }));
    expect(await screen.findByRole('dialog', { name: 'Match Preferences' })).toBeTruthy();
    expect(await screen.findByRole('slider', { name: 'Max distance' })).toBeTruthy();
    await screen.findByDisplayValue('40');
    expect(screen.getByTestId('hide-past-hooks')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    });
    await waitFor(() =>
      expect(PreferencesApi.upsert).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({
          maxDistanceKm: 40,
          minAge: 24,
          maxAge: 36,
        })
      )
    );
  });

  it('Goal 4: Settings renders a top section selector separating General, Account, Privacy, and Mr.OneHook instead of stacked sections', () => {
    useAppStore.setState({ userState: makeState({ subscriptionTier: SubscriptionTier.INFINITY }) });
    render(wrap(<SettingsView user={makeUser()} onLogout={() => {}} onOpenMrOneHookChat={() => {}} />));

    const tablist = screen.getByRole('tablist', { name: 'Settings sections' });
    const tabs = tablist.querySelectorAll('[role="tab"]');
    expect(Array.from(tabs).map((t) => t.textContent?.trim())).toEqual(['General', 'Account', 'Privacy', 'Mr.OneHook']);

    // Initially only General panel is shown.
    expect(screen.getByRole('tabpanel')).toBeTruthy();
    expect(screen.getByText('Display & Appearance')).toBeTruthy();
    expect(screen.getByText('Invite a friend')).toBeTruthy();
    expect(screen.queryByText('Membership')).toBeNull();
    expect(screen.queryByText('Personalization')).toBeNull();

    // Select Account -> shows Account panel only.
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    expect(screen.getByText('Membership')).toBeTruthy();
    expect(screen.getByText('Account recovery')).toBeTruthy();
    expect(screen.queryByText('Display & Appearance')).toBeNull();
    expect(screen.queryByText('Personalization')).toBeNull();

    // Select Mr.OneHook -> shows Mr.OneHook panel only.
    fireEvent.click(screen.getByRole('tab', { name: 'Mr.OneHook' }));
    expect(screen.getByText('Personalization')).toBeTruthy();
    expect(screen.queryByText('Display & Appearance')).toBeNull();
    expect(screen.queryByText('Membership')).toBeNull();
  });
});
