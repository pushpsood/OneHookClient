import { MatchingContext, blocksMatching, useMatchingSession } from '../features/matching/controls';
import { PreferencesApi } from '../api/preferences';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Lock, MessageCircle, Sparkles } from 'lucide-react';
import { UserState } from '../types';
import { isPaidSubscriptionTier, subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { MrOneHookPlan } from 'onehook-mr-onehook-client';
import { isPaidTier, useAppStore } from '../store/app-store';
import { openMrOneHookPro, useMrOneHookPro } from '../store/mr-onehook-pro-store';
import { clearChatActivity, useChatActivityStore } from '../store/archive-store';
import { confirmIntroduction } from '../lib/confirm-introduction';
import {
  setMatchingTabHiddenInStore,
  useCandidates,
  useProfile,
  useSwipe,
  useUserState,
} from '../hooks/use-api';
import { useUserLocation } from '../hooks/use-user-location';
import { useProfileReviews } from '../hooks/use-profile-reviews';
import { useAppNotifications } from '../hooks/use-app-notifications';
import { useSessionEnded } from '../hooks/use-session-ended';
import { claimSessionEnd, releaseSessionEnd } from '../lib/session-ended';
import { useDeliveryReceipts } from '../hooks/use-delivery-receipts';
import type { AppNotificationDestination } from '../lib/notification-effects';
import { useViewPassRefreshers } from '../hooks/use-view-pass-refreshers';
import { ApiError } from '../lib/api-client';
import { errorMessage } from '../lib/api-errors';
import { MatchingApi } from '../api/matching';
import { StateApi } from '../api/state';
import { getCognitoAuth } from '../lib/cognito-auth';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { ACCOUNT_LOAD_ERROR_COPY, AccountLoadError } from '../components/common/AccountLoadError';
import { Seo } from '../components/common/Seo';
import { useToast } from '../components/common/Toast';
import { useMatchingReadiness } from '../features/settings/matching-mode';
import { preloadPhoto } from '../utils/media-url';
import { useDiscoveryDeck } from '../features/discovery/use-discovery-deck';
import { DiscoveryView } from '../features/discovery/DiscoveryView';
import { DiscoverySneakPeek } from '../features/discovery/DiscoverySneakPeek';
import { LikesYouView } from '../features/discovery/LikesYouView';
import type { LikeTargetType } from '../api/rest';
import { ChatView } from '../features/chat/ChatView';
import { KeepHooksChooser } from '../features/chat/KeepHooksChooser';
import { ProfileView } from '../features/profile/ProfileView';
import { SettingsView } from '../features/settings/SettingsView';
import { MATCHING_INTRO_COPY, MatchingIntroView } from '../features/matching/MatchingIntroView';
import { ResearchConsentAsk } from '../features/research/ResearchConsentAsk';
import { KeyRecoveryResponder } from '../components/chat/KeyRecoveryResponder';
import { ChatIntroStoriesDialog } from '../components/chat/ChatOverlays';
import { MrOneHookProSheet } from '../components/chat/MrOneHookProSheet';
import { useHistoryUnlock } from '../hooks/use-history-unlock';
import { DeviceRevokedError, onDeviceRevoked } from '../lib/chat-encryption';
import { useChatRefusals } from '../hooks/use-chat-refusals';
import { PasskeyUpdatePrompt } from '../components/chat/PasskeyUpdatePrompt';
import {
  startAnalytics,
  stopAnalytics,
  trackScreenView,
  trackCardSwipe,
  trackHookedStateView,
  APP_TAB_SCREEN,
  HookedStateAction,
  UiElement,
  trackProps,
} from '../lib/analytics/analytics';
import {
  appTabsFor,
  canDiscover,
  defaultTabFor,
  hasDiscoveryAccess,
  isMatchingOn,
  resolveTab,
  type AppTab,
} from '../lib/app-mode';
import { ownAvatar } from '../lib/profile-model';
import { BottomTabBar } from './BottomTabBar';
import { SiteFooter } from '../components/common/SiteFooter';
import { TopBar } from './TopBar';
import { DesktopSidebar } from './DesktopSidebar';
import { LogoutConfirmDialog } from './LogoutConfirmDialog';
import { CallProvider } from './CallProvider';
import { useTheme } from '../lib/theme';

const tabAnimation = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: 0.15 },
};

function DiscoveryChatButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...trackProps(UiElement.NAV_HOOKED_GO_TO_CHAT)}
      className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
    >
      Go to Chat
    </button>
  );
}

function HookedActions({ userId, onOpenChat, onOpenMrOneHook }: {
  userId: string;
  onOpenChat: () => void;
  onOpenMrOneHook: () => void;
}) {
  const pro = useMrOneHookPro(userId);
  const showUpgrade = pro.proVisible && pro.plan === MrOneHookPlan.FREE;
  const [tour, setTour] = useState<'chat' | 'mrOneHook' | null>(null);
  const tourStyle = 'flex w-full min-h-11 items-center justify-center gap-2 rounded-lg border border-border text-sm font-medium hover:bg-accent/5 cursor-pointer';
  return (
    <div className="flex flex-col gap-3">
      <DiscoveryChatButton onClick={onOpenChat} />
      {showUpgrade && (
        <button
          type="button"
          onClick={openMrOneHookPro}
          {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
          className="w-full py-3 bg-[#e0559a] dark:bg-[#ff8fc7] text-[#1a0a12] text-sm font-semibold rounded-lg hover:brightness-95 transition cursor-pointer"
        >
          Get Mr OneHook Pro
        </button>
      )}
      <button
        type="button"
        onClick={() => setTour('mrOneHook')}
        data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_tour_open"
        className={tourStyle}
      >
        <Sparkles className="size-4" aria-hidden="true" /> How Mr.OneHook works
      </button>
      <button
        type="button"
        onClick={() => setTour('chat')}
        data-track-exempt="disabled: pending telemetry web parity enablement for profile.chat_tour_open"
        className={tourStyle}
      >
        <MessageCircle className="size-4" aria-hidden="true" /> How OneHook chat works
      </button>
      {tour && (
        <ChatIntroStoriesDialog
          open
          topic={tour}
          onClose={() => setTour(null)}
          onOpenChat={tour === 'mrOneHook' ? onOpenMrOneHook : onOpenChat}
        />
      )}
    </div>
  );
}

export function AppContent() {
  const navigate = useNavigate();
  const { currentUser, logout, userState } = useAppStore();
  // The shell is computed from the matching mode: a chat-only member (OFF / ERASING) gets the
  // Matching intro, Chat, Profile and Settings, and nothing that calls /matching/* is mounted
  // (lib/app-mode.ts).
  const [appState, setAppState] = useState<AppTab>(() => defaultTabFor(userState));
  const matchingOn = isMatchingOn(userState);
  const matchingSession = useMatchingSession(userState);
  const { controls, checking, failed } = matchingSession;
  const blocked = checking || failed || blocksMatching(userState, controls);
  const canUseDiscovery = !blocked && matchingOn && hasDiscoveryAccess(userState);
  const requestedScreen = appState === 'DISCOVERY' && canUseDiscovery ? 'DISCOVERY'
    : appState === 'LIKES' && matchingOn && !blocked ? 'LIKES' : undefined;
  const readiness = useMatchingReadiness(
    currentUser?.id === userState?.userId ? userState?.userId : undefined,
    userState?.matching.generation, requestedScreen, Boolean(blocked || userState?.discoveryPaused || userState?.selectionRequired)
  );
  const matchingSynced = matchingOn && readiness.synced && !blocked;
  const discoveryReady = appState === 'DISCOVERY' && canDiscover(userState) && readiness.status === 'READY' && !blocked;
  const tabs = appTabsFor(userState);
  // Set by every "Turn on matching" / "Edit matching profile" entry: Profile opens with the matching
  // profile builder showing, and clears it once it has done so.
  const [openMatchingBuilder, setOpenMatchingBuilder] = useState(false);
  const showMatchingBuilder = () => {
    if (!hasDiscoveryAccess(userState)) return;
    setOpenMatchingBuilder(true);
    setAppState('PROFILE');
  };
  const { resolvedTheme } = useTheme();

  // Scope the theme strictly to the /app route and restore default non-app styles when leaving /app
  useEffect(() => {
    const root = document.documentElement;
    const themeClass = resolvedTheme === 'dark' ? 'app-theme-dark' : 'app-theme-light';
    root.classList.add(themeClass);
    if (resolvedTheme === 'dark') {
      root.classList.remove('app-theme-light');
    } else {
      root.classList.remove('app-theme-dark');
    }

    return () => {
      // Clean up completely so landing, login, terms, etc. remain 100% untouched
      root.classList.remove('app-theme-dark', 'app-theme-light');
    };
  }, [resolvedTheme]);

  // Matching turned off, or the Matching tab hidden (here or on another device): leave a tab the
  // shell no longer has.
  useEffect(() => {
    setAppState((tab) => resolveTab(tab, userState));
  }, [userState?.matching.status, userState?.matchingTabHidden, userState?.subscriptionTier]);

  const { passkeyToUpdate } = useHistoryUnlock(currentUser?.id);
  const { loading: profileLoading, error: profileError, refetch: refetchProfile } = useProfile();

  const { refetch: refetchUserState } = useUserState();
  useViewPassRefreshers(matchingSynced);
  const unreadChatCount = useChatActivityStore((s) =>
    s.hasNewActivity ? Math.max(1, s.unreadMatchIds.size) : 0
  );
  const [openRequestsTrigger, setOpenRequestsTrigger] = useState(0);
  const [openArchivesTrigger, setOpenArchivesTrigger] = useState(0);
  const [openMrOneHookTrigger, setOpenMrOneHookTrigger] = useState(0);
  const [pendingLikesCount, setPendingLikesCount] = useState(0);
  const [notifBanner, setNotifBanner] = useState<{
    message: string;
    destination: AppNotificationDestination;
  } | null>(null);

  // Delivered receipts the moment a partner message reaches this device, on any screen.
  const hookMatchIds = useMemo(() => userState?.hooks?.map((h) => h.matchId), [userState?.hooks]);
  useDeliveryReceipts(currentUser?.id, hookMatchIds);
  const reviews = useProfileReviews(currentUser, appState === 'PROFILE');
  useAppNotifications(currentUser?.id, refetchProfile, setNotifBanner, reviews.review, matchingSession.refresh);
  // The account was deleted or Cognito revoked this session elsewhere: sign out and say why.
  useSessionEnded(currentUser?.id);
  // Chat refusals from any call: a removed device (DEVICE_REVOKED), and on reconnect, conversations
  // that were erased or ended while this device missed HOOK_ENDED.
  useChatRefusals(currentUser?.id);

  useEffect(() => {
    if (appState === 'MATCHES') clearChatActivity();
  }, [appState]);

  useEffect(() => {
    if (!matchingSynced) {
      setPendingLikesCount(0);
      return;
    }
    let active = true;
    const loadLikesCount = () => {
      MatchingApi.pendingLikeCount()
        .then((res) => {
          if (active) setPendingLikesCount(res.received ?? 0);
        })
        .catch(() => undefined);
    };
    loadLikesCount();
    window.addEventListener('onehook:likes-updated', loadLikesCount);
    return () => {
      active = false;
      window.removeEventListener('onehook:likes-updated', loadLikesCount);
    };
  }, [matchingSynced, userState?.userId]);

  useEffect(() => {
    if (!notifBanner) return;
    const t = setTimeout(() => setNotifBanner(null), 8000);
    return () => clearTimeout(t);
  }, [notifBanner]);

  const openRequests = () => {
    setAppState('MATCHES');
    setOpenRequestsTrigger((n) => n + 1);
  };
  const openArchives = () => {
    setAppState('MATCHES');
    setOpenArchivesTrigger((n) => n + 1);
  };

  const routeNotificationDestination = (dest: AppNotificationDestination) => {
    setNotifBanner(null);
    switch (dest.kind) {
      case 'conversation':
        if (dest.matchId) setActiveMatchId(dest.matchId);
        setAppState('MATCHES');
        break;
      case 'hookRequests':
        openRequests();
        break;
      case 'archivedChats':
        openArchives();
        break;
      case 'likesYou':
        setAppState(resolveTab('LIKES', userState));
        break;
      case 'matchingSettings':
        setAppState('SETTINGS');
        break;
      case 'none':
      default:
        break;
    }
  };
  const paid = useAppStore(isPaidTier);
  const paidTierName = userState?.subscriptionTier
    ? subscriptionTierDisplayName(userState.subscriptionTier)
    : undefined;
  const [upgrading, setUpgrading] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  // Location exists only for discovery: no prompt and no POST /matching/location while matching is off.
  const { coords: userCoords } = useUserLocation(
    currentUser?.id,
    currentUser?.currentLocation || currentUser?.hometown,
    discoveryReady
  );

  const handleUpgrade = async () => {
    if (!currentUser) return;
    setUpgrading(true);
    try {
      await StateApi.reconcileEntitlements();
      const auth = getCognitoAuth();
      await auth.refreshAccessToken();
      await Promise.all([refetchUserState(), refetchProfile()]);
      const tier = useAppStore.getState().userState?.subscriptionTier;
      showToast(
        isPaidSubscriptionTier(tier)
          ? `Welcome to ${subscriptionTierDisplayName(tier!)}! 🎉`
          : 'Your membership is up to date.',
        'success'
      );
    } catch (error) {
      console.error('Upgrade failed:', error);
      showToast("We couldn't complete your upgrade. Please try again.", 'error');
    } finally {
      setUpgrading(false);
    }
  };

  const [topics, setTopics] = useState<string[]>([]);
  const {
    candidates,
    loading: candidatesLoading,
    timing: deckTiming,
    error: candidatesError,
    refresh: refreshCandidates,
    category: discoveryCategory,
    availableCategories,
    setCategory: setDiscoveryCategory,
  } = useCandidates(userCoords, {
    topics,
    enabled: discoveryReady,
    visible: appState === 'DISCOVERY' && discoveryReady,
    hooks: userState?.hooks,
    // 403 MATCHING_OFF / DISCOVERY_PAUSED: the state changed under us; re-read it.
    onRefused: () => {
      // A more recent refusal outranks READY even if State hasn't reflected the change yet.
      readiness.invalidate();
      void refetchUserState();
    },
  });
  const { pass, like, loading: swipePending } = useSwipe();
  useEffect(() => {
    if (appState !== 'DISCOVERY' || !canUseDiscovery) setTopics([]);
  }, [appState, canUseDiscovery, userState?.userId]);
  const { candidate, next, recordDecision, undoPass } = useDiscoveryDeck(candidates);
  useEffect(() => {
    if (appState === 'DISCOVERY' && canUseDiscovery && candidate && next) {
      return preloadPhoto(next.photos?.[0]);
    }
  }, [appState, canUseDiscovery, candidate, next]);
  const { showToast } = useToast();

  // "Hide matching screen": the tab goes at once and the app shows Chat; a failure brings it back.
  const hideMatchingTab = async () => {
    setAppState('MATCHES');
    try {
      await setMatchingTabHiddenInStore(true);
      showToast(MATCHING_INTRO_COPY.hidden, 'info');
    } catch (error) {
      console.error('Hiding the Matching tab failed:', error);
      setAppState('MATCHING_INTRO');
      showToast(errorMessage(error, MATCHING_INTRO_COPY.hideFailed), 'error');
    }
  };
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const autoSelectedHookRef = useRef(false);

  useEffect(() => {
    startAnalytics();
    return () => {
      void stopAnalytics();
    };
  }, []);

  useEffect(() => {
    // Web routing state uses its own tab names; analytics always reports the canonical catalog screen.
    trackScreenView(APP_TAB_SCREEN[appState]);
  }, [appState]);

  // A hook takes precedence over the Infinity preview; readiness checks apply only to eligible Infinity discovery.
  const waitingToUnarchive = userState?.unarchiveReserved && !userState?.hooks?.length;
  const discoveryPaused =
    !blocked &&
    matchingOn &&
    (!canUseDiscovery || readiness.synced) &&
    Boolean(userState?.discoveryPaused) &&
    (!waitingToUnarchive || canUseDiscovery);

  // The "one connection at a time" exclusivity overlay was shown — differentiator research signal.
  useEffect(() => {
    if (discoveryPaused && appState === 'DISCOVERY') {
      trackHookedStateView(HookedStateAction.SHOWN);
    }
  }, [discoveryPaused, appState]);

  // Only State saying ONBOARDING sends the member to the wizard. A failed profile read shows the retry
  // screen below: the onboarding guard would send a member past onboarding straight back here
  // (lib/onboarding-route.ts).
  useEffect(() => {
    if (!currentUser && userState?.state === UserState.ONBOARDING) {
      navigate('/onboarding', { replace: true });
    }
  }, [currentUser, userState?.state, navigate]);

  useEffect(() => {
    if (activeMatchId) {
      autoSelectedHookRef.current = true;
      return;
    }
    if (!autoSelectedHookRef.current && userState?.hooks?.length) {
      autoSelectedHookRef.current = true;
      setActiveMatchId(userState.hooks[0].matchId);
    }
  }, [activeMatchId, userState?.hooks]);

  const handlePass = async (targetId: string) => {
    try {
      await (candidate?.swipePass ? pass(targetId, candidate.swipePass) : pass(targetId));
      trackCardSwipe('left', targetId);
      recordDecision(targetId, 'pass');
    } catch (error) {
      if (error instanceof ApiError) {
        showToast(errorMessage(error, "We couldn't send that just now. Please try again."), 'error');
      } else {
        showToast("We couldn't send that just now. Please try again.", 'error');
      }
    }
  };

  const handleLike = async (
    targetId: string,
    comment: string,
    likeTargetType: LikeTargetType,
    likeTargetRef?: string,
    likeKind?: 'LIKE' | 'ROSE'
  ) => {
    const result = await like({ targetId, comment, likeTargetType, likeTargetRef, likeKind, ...(candidate?.swipePass && { viewPass: candidate.swipePass }) });
    recordDecision(targetId, 'like');
    if (result.matched) {
      showToast('You both chose each other. Confirming your conversation…', 'info');
      const committed = await confirmIntroduction(targetId);
      if (committed) {
        setActiveMatchId(committed);
        setAppState('MATCHES');
      } else {
        showToast('No confirmed chat yet. Check your conversations for updates.', 'info');
      }
    } else {
      showToast(
        likeKind === 'ROSE'
          ? 'Your rose is on its way — we’ll let you know if they feel the same.'
          : "Your comment is on its way — we'll let you know if they feel the same.",
        'info'
      );
    }
  };

  // This device was removed from the account (registration answered DEVICE_REVOKED): its keys for the
  // account are already deleted, so sign out and say why. The next sign-in makes a new device.
  useEffect(
    () =>
      onDeviceRevoked(() => {
        // One forced sign-out at a time (the revoked session may be noticed by use-session-ended too).
        if (!claimSessionEnd()) return;
        void (async () => {
          try {
            await getCognitoAuth().logout({ keysAlreadyGone: true });
          } catch (e) {
            console.error('Logout error', e);
          }
          logout();
          showToast(new DeviceRevokedError().message, 'info');
          navigate('/login', { replace: true });
          releaseSessionEnd();
        })();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // Opens the confirmation dialog instead of signing out immediately. The dialog encourages staying
  // signed in and only runs performLogout when the member explicitly confirms.
  const requestLogout = () => setShowLogoutConfirm(true);

  const performLogout = async (options: { removeDeviceKeys?: boolean } = {}) => {
    setShowLogoutConfirm(false);
    try {
      await getCognitoAuth().logout({ removeDeviceKeys: options.removeDeviceKeys });
    } catch (e) {
      console.error('Logout error', e);
    }
    logout();
    showToast("You're signed out.", 'info');
    navigate('/', { replace: true });
  };

  if (profileLoading || (!currentUser && userState?.state === UserState.ONBOARDING)) {
    return <LoadingSpinner fullScreen />;
  }

  if (!currentUser) {
    if (profileError) {
      return (
        <AccountLoadError
          title={ACCOUNT_LOAD_ERROR_COPY.profileTitle}
          error={profileError}
          onRetry={() => void refetchProfile()}
          retrying={profileLoading}
        />
      );
    }

    return <LoadingSpinner fullScreen />;
  }

  // R24: after a downgrade below the current hooks the member must choose which to keep before using
  // the app; every conversation of theirs is suspended until then.
  if (userState?.selectionRequired) {
    return (
      <KeepHooksChooser
        userState={userState}
        onKept={async () => {
          await refetchUserState();
          setAppState('MATCHES');
        }}
        onUpgrade={handleUpgrade}
        upgrading={upgrading}
      />
    );
  }

  const refreshAccount = async () => {
    await Promise.all([refetchUserState(), refetchProfile()]);
  };
  // Only an intentional foreground visit counts. Mounts, redirects and prefetches do not.
  const visitTab = (tab: AppTab) => {
    setAppState(tab);
    if (!userState || !matchingOn || !controls || blocked || userState.discoveryPaused ||
        document.visibilityState !== 'visible') return;
    if ((tab === 'DISCOVERY' && canUseDiscovery) || tab === 'LIKES') {
      void PreferencesApi.recordActivity(userState.userId, tab === 'LIKES' ? 'LIKES' : 'DISCOVER').catch(() => {});
    }
  };
  const navigation = {
    activeTab: appState,
    tabs,
    onTabChange: visitTab,
    userPhoto: ownAvatar(currentUser),
    likesCount: blocked ? 0 : pendingLikesCount,
    unreadCount: appState === 'MATCHES' ? 0 : unreadChatCount,
  };
  const capacity = userState?.effectiveCapacity ?? 1;
  const openMrOneHookChat = () => {
    autoSelectedHookRef.current = true;
    setActiveMatchId(null);
    setOpenMrOneHookTrigger((n) => n + 1);
    setAppState('MATCHES');
  };
  const openHookedChat = () => {
    trackHookedStateView(HookedStateAction.GO_TO_CHAT);
    setOpenMrOneHookTrigger(0);
    if (userState?.hooks?.length) setActiveMatchId(userState.hooks[0].matchId);
    setAppState('MATCHES');
  };

  return (
    <MatchingContext.Provider value={matchingSession}>
    <CallProvider currentUserId={currentUser.id}>
      <div
        className={`app-container ${resolvedTheme === 'dark' ? 'app-theme-dark' : 'app-theme-light'} h-[100dvh] bg-bg text-text flex flex-col overflow-hidden`}
      >
        {/* Signed-in tab title. The crawler-facing "/app" prerender says "Sign In Required" (see
          seo-routes.ts); a logged-in member instead sees a clean title. Always noindex. */}
        <Seo
          title="OneHook"
          description="Your private OneHook space — your match, end-to-end encrypted chats, calls and profile."
          path="/app"
          noindex
        />
        <TopBar
          activeTab={appState}
          onNavigateToDiscovery={() => visitTab(defaultTabFor(userState))}
          paidTierName={paid ? paidTierName : undefined}
        />

        {/* Main App Body Row: Left Navigation Rail + Content Area */}
        <div className="flex-1 flex flex-row min-w-0 min-h-0 overflow-hidden relative">
          <DesktopSidebar {...navigation} onLogout={requestLogout} />

          {/* Main Content Column */}
          <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative">
            {reviews.notices.length > 0 && (
              <section role="status" className="mx-4 mt-2 p-4 bg-surface-card border border-border rounded-xl text-sm text-text">
                <h2 className="font-bold">Profile content removed</h2>
                <p className="mt-1 text-text-secondary">We removed these items because they didn’t meet our community guidelines.</p>
                <ul className="mt-1 max-h-28 overflow-auto">
                  {reviews.notices.map(item => <li key={item.id}>{item.body}</li>)}
                </ul>
                <div className="mt-2 flex gap-2">
                  <button type="button" className="min-h-11 px-4 rounded-lg bg-accent text-bg font-semibold"
                    data-track-exempt="disabled: notification banner quick route"
                    onClick={() => { reviews.acknowledge(); setAppState('PROFILE'); }}>Edit profile</button>
                  <button type="button" className="min-h-11 px-4 text-text-secondary"
                    data-track-exempt="disabled: notification banner dismiss" onClick={reviews.acknowledge}>Dismiss</button>
                </div>
              </section>
            )}
            {notifBanner && (
              <div
                role="status"
                className="mx-4 mt-2 px-3 py-2 bg-surface-card border border-accent/40 rounded-xl shadow-sm flex items-center justify-between gap-3 text-xs text-text"
              >
                <span className="min-w-0 break-words">{notifBanner.message}</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => routeNotificationDestination(notifBanner.destination)}
                    data-track-exempt="disabled: notification banner quick route"
                    className="px-3 min-h-10 rounded-lg bg-accent text-bg font-semibold text-xs"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => setNotifBanner(null)}
                    data-track-exempt="disabled: notification banner dismiss"
                    className="size-10 text-lg text-text-secondary hover:text-text"
                    aria-label="Dismiss notification"
                  >
                    ×
                  </button>
                </div>
              </div>
            )}
            {profileError && (
              <div
                role="alert"
                className="px-4 py-2 bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-medium border-b border-red-500/20 shrink-0"
              >
                {errorMessage(profileError, 'Couldn’t refresh your profile. Showing saved details.')}
              </div>
            )}

            {/* Active Screen View */}
            <main className="flex-1 overflow-hidden min-h-0 bg-bg">
                {blocked && (appState === 'DISCOVERY' || appState === 'LIKES') && (
                  <motion.div key="matching-blocked" {...tabAnimation} className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
                    <h2 className="text-lg font-semibold" role="status">
                      {checking ? 'Checking matching…' : failed ? 'Couldn’t refresh matching' : controls?.paused ? 'Matching is paused' :
                        controls?.reservedArchiveId || userState?.unarchiveReserved ? 'Waiting to unarchive' : 'One connection at a time'}
                    </h2>
                    {!checking && (failed ? (
                      <button type="button" {...trackProps(UiElement.DISCOVER_RETRY)} className="text-ig-blue" onClick={() => void matchingSession.refresh()}>Try again</button>
                    ) : <>
                      <p className="text-sm text-text-secondary max-w-sm">{controls?.paused
                        ? 'Resume in Settings when you’re ready. Likes, requests and chats stay. Timers keep running.'
                        : controls?.reservedArchiveId || userState?.unarchiveReserved
                          ? 'Your request to reopen a chat reserves your connection. Discover and Likes are hidden until they answer or you withdraw.'
                          : 'While hooked, you’re hidden in Discover. You can’t send or receive likes or roses. You can still review hook requests.'}</p>
                      {controls?.paused && <button type="button" data-track-exempt="disabled: private matching settings" className="text-ig-blue" onClick={() => setAppState('SETTINGS')}>Open Settings</button>}
                      <button type="button" data-track-exempt="disabled: private requests" className="text-ig-blue" onClick={openRequests}>Hook requests</button>
                      <button type="button" {...trackProps(UiElement.NAV_TAB_SELECT, { value: APP_TAB_SCREEN.MATCHES })} onClick={() => setAppState('MATCHES')}>Go to chats</button>
                    </>)}
                  </motion.div>
                )}
                {!blocked && ((appState === 'DISCOVERY' && canUseDiscovery && !discoveryPaused && !discoveryReady)
                    || (appState === 'LIKES' && matchingOn && !matchingSynced)) && (
                  <motion.div key={appState === 'LIKES' ? 'likes' : 'discovery'} {...tabAnimation} className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
                    <div role="status" className="max-w-sm">
                      {readiness.status === 'CHECKING' || readiness.status === 'PREPARING' ? (
                        <>
                          <h2 className="text-lg font-semibold">We’re getting your matches ready</h2>
                          <p className="mt-2 text-sm text-text-secondary">Matching is on. You can keep using OneHook while we get things ready.</p>
                        </>
                      ) : <p>{readiness.status === 'PAUSED' ? 'Discovery is paused.' : 'We couldn’t confirm matching is ready yet.'}</p>}
                    </div>
                    {readiness.status !== 'CHECKING' && (
                      <button type="button" {...trackProps(UiElement.DISCOVER_RETRY)} className="font-semibold text-ig-blue"
                        onClick={() => { void refetchUserState(); readiness.retry(); }}>Check again</button>
                    )}
                    <button type="button" className="text-sm font-medium"
                      {...trackProps(UiElement.NAV_TAB_SELECT, { value: APP_TAB_SCREEN.MATCHES })}
                      onClick={() => setAppState('MATCHES')}>Go to chats</button>
                  </motion.div>
                )}
                {appState === 'DISCOVERY' && discoveryReady && (
                  <motion.div key="discovery" {...tabAnimation} className="h-full">
                    <DiscoveryView
                      timing={deckTiming}
                      topics={topics}
                      onClearTopics={() => setTopics([])}
                      candidate={candidate}
                      onUndo={undoPass}
                      swipePending={swipePending}
                      category={discoveryCategory}
                      availableCategories={availableCategories}
                      onCategoryChange={setDiscoveryCategory}
                      loading={candidatesLoading}
                      error={candidatesError}
                      currentUser={currentUser}
                      onPass={handlePass}
                      onLike={handleLike}
                      onRetry={refreshCandidates}
                      onOpenRequests={openRequests}
                      onOpenArchives={openArchives}
                    />
                  </motion.div>
                )}
                {!blocked && appState === 'DISCOVERY' && !discoveryPaused && !hasDiscoveryAccess(userState) && (
                  <motion.div key="discovery-sneak-peek" {...tabAnimation} className="h-full">
                    <DiscoverySneakPeek />
                  </motion.div>
                )}
                {appState === 'LIKES' && matchingSynced && (
                  <motion.div key="likes" {...tabAnimation} className="h-full">
                    <LikesYouView
                      onOpenRequests={openRequests}
                      onOpenArchives={openArchives}
                      onMatched={async (matchId) => {
                        if (matchId) setActiveMatchId(matchId);
                        await refetchUserState();
                        setAppState('MATCHES');
                      }}
                    />
                  </motion.div>
                )}
                {appState === 'MATCHING_INTRO' && !matchingOn && hasDiscoveryAccess(userState) && (
                  <motion.div key="matching-intro" {...tabAnimation} className="h-full">
                    {/* Mounted exactly like DiscoveryView above: it is a locked preview of that screen. */}
                    <MatchingIntroView
                      erasing={userState?.matching.status === 'ERASING'}
                      onTurnOn={showMatchingBuilder}
                      onHide={hideMatchingTab}
                    />
                  </motion.div>
                )}
                {appState === 'MATCHES' && (
                  <motion.div key="chat" {...tabAnimation} className="h-full">
                    <ChatView
                      currentUser={currentUser}
                      userState={userState}
                      activeMatchId={activeMatchId}
                      onSelectMatch={(matchId) => {
                        autoSelectedHookRef.current = true;
                        setActiveMatchId(matchId);
                      }}
                      onRefetchState={async () => {
                        await refetchUserState();
                      }}
                      onNavigateToDiscovery={
                        canUseDiscovery ? () => visitTab('DISCOVERY') : undefined
                      }
                      openRequestsTrigger={openRequestsTrigger}
                      openArchivesTrigger={openArchivesTrigger}
                      openMrOneHookTrigger={openMrOneHookTrigger}
                    />
                  </motion.div>
                )}
                {appState === 'PROFILE' && (
                  <motion.div
                    key="profile"
                    {...tabAnimation}
                    className="h-full overflow-y-auto bg-bg text-text"
                  >
                    <div className="max-w-3xl mx-auto p-4 sm:p-8">
                      <ProfileView
                        user={currentUser}
                        onSaved={refetchProfile}
                        onOpenSettings={() => setAppState('SETTINGS')}
                        openMatchingBuilder={openMatchingBuilder}
                        onMatchingBuilderOpened={() => setOpenMatchingBuilder(false)}
                        onMatchingChanged={refreshAccount}
                      />
                    </div>
                  </motion.div>
                )}
                {appState === 'SETTINGS' && (
                  <motion.div
                    key="settings"
                    {...tabAnimation}
                    className="h-full overflow-y-auto bg-bg text-text"
                  >
                    <div className="max-w-3xl mx-auto p-4 sm:p-8">
                      <SettingsView
                        user={currentUser}
                        onUpgrade={handleUpgrade}
                        upgrading={upgrading}
                        onVerified={refetchProfile}
                        onLogout={requestLogout}
                        onMatchingChanged={refreshAccount}
                        onOpenMatchingProfile={showMatchingBuilder}
                        onOpenMrOneHookChat={openMrOneHookChat}
                        onNavigateToDiscovery={() => visitTab(defaultTabFor(userState))}
                      />
                    </div>
                  </motion.div>
                )}
            </main>

            <BottomTabBar {...navigation} />
          </div>
        </div>

        <div className="hidden md:block shrink-0 relative z-40" data-call-widget-floor="">
          <SiteFooter compact inApp />
        </div>

        <PasskeyUpdatePrompt userId={currentUser?.id} passkey={passkeyToUpdate} />

        {/* Discovery paused: the member holds as many hooks as their plan allows (R6). */}
        <AnimatePresence>
          {discoveryPaused && appState === 'DISCOVERY' && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              role="dialog"
              aria-modal="true"
              aria-labelledby="discovery-paused-title"
              className="fixed inset-0 z-[60] bg-surface-card/95 backdrop-blur-sm flex overflow-y-auto p-6 text-text"
            >
              <div className={`m-auto grid w-full max-w-sm items-center gap-6 text-center ${waitingToUnarchive ? '' : 'landscape:min-[560px]:max-w-3xl landscape:min-[560px]:grid-cols-2 landscape:min-[560px]:gap-10'}`}>
                <div className="space-y-3">
                  <div className="flex flex-col items-center gap-5">
                    <div className="flex size-16 items-center justify-center rounded-full border-2 border-accent">
                      <Lock className="size-6" aria-hidden="true" />
                    </div>
                    <h2 id="discovery-paused-title" className="text-xl font-semibold text-text">
                      {waitingToUnarchive ? 'Waiting to Unarchive' : 'You\u2019re Hooked'}
                    </h2>
                  </div>
                  <p className="text-sm text-text-secondary leading-relaxed">
                    {waitingToUnarchive
                      ? 'Your unarchive request reserves your connection slot while we wait for their answer. Discovery is paused so your focus stays clear.'
                      : capacity > 1
                        ? `You have ${capacity} hooks, the most your plan allows. Discovery is paused until one of them ends, and nobody sees you in theirs.`
                        : 'Discovery is paused while you’re hooked. Neither of you can send or receive new likes or roses.'}
                  </p>
                </div>
                {waitingToUnarchive ? (
                  <DiscoveryChatButton onClick={openHookedChat} />
                ) : (
                  <HookedActions userId={currentUser.id} onOpenChat={openHookedChat} onOpenMrOneHook={openMrOneHookChat} />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Background key recovery responder */}
        <KeyRecoveryResponder />

        {/* Shared by Discovery, Mr OneHook chat and Settings */}
        <MrOneHookProSheet />

        {/* One-time, non-blocking research ask once onboarding is done (once per account per consent version) */}
        <ResearchConsentAsk userId={currentUser.id} />

        {/* Logout confirmation — dims the app and encourages staying signed in on a personal device */}
        <LogoutConfirmDialog
          open={showLogoutConfirm}
          onStay={() => setShowLogoutConfirm(false)}
          onConfirm={performLogout}
        />
      </div>
    </CallProvider>
    </MatchingContext.Provider>
  );
}
