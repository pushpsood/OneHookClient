import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Lock } from 'lucide-react';
import { SubscriptionTier, UserState } from '../types';
import { isPaidSubscriptionTier, subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { isPaidTier, useAppStore } from '../store/app-store';
import { clearChatActivity, useChatActivityStore } from '../store/archive-store';
import { confirmIntroduction } from '../lib/confirm-introduction';
import { setMatchingTabHiddenInStore, useCandidates, useProfile, useSwipe, useUserState } from '../hooks/use-api';
import { useUserLocation } from '../hooks/use-user-location';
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
import { Seo } from '../components/common/Seo';
import { useToast } from '../../src/components/common/Toast';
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
import { MrOneHookProSheet } from '../components/chat/MrOneHookProSheet';
import { useHistoryUnlock } from '../hooks/use-history-unlock';
import { DeviceRevokedError, onDeviceRevoked } from '../lib/chat-encryption';
import { PasskeyUpdatePrompt } from '../components/chat/PasskeyUpdatePrompt';
import { startAnalytics, stopAnalytics, trackScreenView, trackHookedStateView, APP_TAB_SCREEN, HookedStateAction, UiElement, trackProps } from '../lib/analytics/analytics';
import { appTabsFor, canDiscover, defaultTabFor, hasDiscoveryAccess, isMatchingOn, resolveTab, type AppTab } from '../lib/app-mode';
import { ownAvatar } from '../lib/profile-model';
import { BottomTabBar } from './BottomTabBar';
import { SiteFooter } from '../components/common/SiteFooter';
import { TopBar } from './TopBar';
import { DesktopSidebar } from './DesktopSidebar';
import { SearchDrawer } from './SearchDrawer';
import { CreateModal } from './CreateModal';
import { LogoutConfirmDialog } from './LogoutConfirmDialog';
import { CallProvider } from './CallProvider';
import { useTheme } from '../lib/theme';

export function AppContent() {
  const navigate = useNavigate();
  const { currentUser, setCurrentUser, logout, userState } = useAppStore();
  // The shell is computed from the matching mode: a chat-only member (OFF / ERASING) gets the
  // Matching intro, Chat, Profile and Settings, and nothing that calls /matching/* is mounted
  // (lib/app-mode.ts).
  const [appState, setAppState] = useState<AppTab>(() => defaultTabFor(userState));
  const matchingOn = isMatchingOn(userState);
  const canUseDiscovery = matchingOn && hasDiscoveryAccess(userState);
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
  const {
    profile,
    loading: profileLoading,
    error: profileError,
    refetch: refetchProfile,
  } = useProfile();

  const { refetch: refetchUserState } = useUserState();
  useViewPassRefreshers(matchingOn);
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
  useAppNotifications(currentUser?.id, refetchProfile, (evt) => {
    setNotifBanner(evt);
  });
  // The account was deleted or Cognito revoked this session elsewhere: sign out and say why.
  useSessionEnded(currentUser?.id);

  useEffect(() => {
    if (appState === 'MATCHES') clearChatActivity();
  }, [appState]);

  useEffect(() => {
    if (!matchingOn) {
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
  }, [matchingOn]);

  useEffect(() => {
    if (!notifBanner) return;
    const t = setTimeout(() => setNotifBanner(null), 8000);
    return () => clearTimeout(t);
  }, [notifBanner]);

  const routeNotificationDestination = (dest: AppNotificationDestination) => {
    setNotifBanner(null);
    switch (dest.kind) {
      case 'conversation':
        if (dest.matchId) setActiveMatchId(dest.matchId);
        setAppState('MATCHES');
        break;
      case 'hookRequests':
        setAppState('MATCHES');
        setOpenRequestsTrigger((n) => n + 1);
        break;
      case 'archivedChats':
        setAppState('MATCHES');
        setOpenArchivesTrigger((n) => n + 1);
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
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  // Location exists only for discovery: no prompt and no POST /matching/location while matching is off.
  const { coords: userCoords } = useUserLocation(
    currentUser?.id,
    currentUser?.currentLocation || currentUser?.hometown,
    matchingOn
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
        isPaidSubscriptionTier(tier) ? `Welcome to ${subscriptionTierDisplayName(tier!)}! 🎉` : 'Your membership is up to date.',
        'success',
      );
    } catch (error) {
      console.error('Upgrade failed:', error);
      showToast("We couldn't complete your upgrade. Please try again.", 'error');
    } finally {
      setUpgrading(false);
    }
  };

  const {
    candidates,
    loading: candidatesLoading,
    error: candidatesError,
    refresh: refreshCandidates,
    category: discoveryCategory,
    availableCategories,
    setCategory: setDiscoveryCategory,
  } = useCandidates(userCoords, {
    enabled: canDiscover(userState),
    hooks: userState?.hooks,
    // 403 MATCHING_OFF / DISCOVERY_PAUSED: the state changed under us; re-read it.
    onRefused: () => void refetchUserState(),
  });
  const { pass, like } = useSwipe();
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
    if (profile) {
      setCurrentUser(profile);
    }
  }, [profile, setCurrentUser]);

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

  // Discovery is paused only at capacity (R6): while hooked, or while an outgoing unarchive request
  // reserves the member's one slot (the backend folds both into discoveryPaused).
  const discoveryPaused = canUseDiscovery && Boolean(userState?.discoveryPaused);

  // The "one connection at a time" exclusivity overlay was shown — differentiator research signal.
  useEffect(() => {
    if (discoveryPaused && appState === 'DISCOVERY') {
      trackHookedStateView(HookedStateAction.SHOWN);
    }
  }, [discoveryPaused, appState]);

  useEffect(() => {
    if (!currentUser && (profileError || userState?.state === UserState.ONBOARDING)) {
      navigate('/onboarding', { replace: true });
    }
  }, [currentUser, profileError, userState?.state, navigate]);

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
      await pass(targetId);
      return true;
    } catch (error) {
      if (error instanceof ApiError) {
        showToast(error.message, 'error');
      } else {
        showToast("We couldn't send that just now. Please try again.", 'error');
      }
      return false;
    }
  };

  const handleLike = async (
    targetId: string,
    comment: string,
    likeTargetType: LikeTargetType,
    likeTargetRef?: string,
    likeKind?: 'LIKE' | 'ROSE'
  ) => {
    const result = await like({ targetId, comment, likeTargetType, likeTargetRef, likeKind });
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
    return true;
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

  if (
    profileLoading ||
    (!currentUser && (profileError || userState?.state === UserState.ONBOARDING))
  ) {
    return <LoadingSpinner fullScreen />;
  }

  if (!currentUser) {
    if (profileError) {
      return (
        <div className="min-h-dvh bg-bg text-text flex items-center justify-center p-4 sm:p-6">
          <div className="max-w-sm w-full text-center space-y-6">
            <h2 className="text-xl font-semibold">
              We Couldn&rsquo;t Load Your Profile
            </h2>
            <p className="text-sm text-text-secondary">
              {profileError.message || 'Something went wrong. Please try again.'}
            </p>
            <button
              onClick={async () => {
                try {
                  await getCognitoAuth().logout();
                } catch (e) {
                  console.error(e);
                }
                logout();
                navigate('/login');
              }}
              {...trackProps(UiElement.SETTINGS_SIGN_OUT)}
              className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
            >
              Back to Sign In
            </button>
            <button
              onClick={() => refetchProfile()}
              {...trackProps(UiElement.PROFILE_RETRY)}
              className="w-full py-3 border border-border text-sm font-semibold rounded-lg hover:bg-surface-hover transition-colors cursor-pointer"
            >
              Try Again
            </button>
          </div>
        </div>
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

  const userPhoto = ownAvatar(currentUser);
  const capacity = userState?.effectiveCapacity ?? 1;

  return (
    <CallProvider currentUserId={currentUser.id}>
    <div className={`app-container ${resolvedTheme === 'dark' ? 'app-theme-dark' : 'app-theme-light'} h-[100dvh] bg-bg text-text flex flex-col overflow-hidden`}>
      {/* Signed-in tab title. The crawler-facing "/app" prerender says "Sign In Required" (see
          seo-routes.ts); a logged-in member instead sees a clean title. Always noindex. */}
      <Seo
        title="OneHook"
        description="Your private OneHook space — your match, end-to-end encrypted chats, calls and profile."
        path="/app"
        noindex
      />
      {/* Common Full-Width Header expanding from left to right with OneHook logo in the centre */}
      <TopBar
        activeTab={appState}
        onNavigateToChat={() => setAppState('MATCHES')}
        onNavigateToLikes={() => setAppState(resolveTab('LIKES', userState))}
        onNavigateToDiscovery={() => setAppState(defaultTabFor(userState))}
        onOpenSettings={() => setAppState('SETTINGS')}
        paidTierName={paid ? paidTierName : undefined}
        userPhoto={userPhoto}
      />

      {/* Main App Body Row: Left Navigation Rail + Content Area */}
      <div className="flex-1 flex flex-row min-w-0 min-h-0 overflow-hidden relative">
        {/* Desktop Left Navigation Rail (items vertically centered in left corner) */}
        <DesktopSidebar
          activeTab={appState}
          tabs={tabs}
          onTabChange={setAppState}
          currentUser={currentUser}
          likesCount={pendingLikesCount}
          unreadCount={appState === 'MATCHES' ? 0 : unreadChatCount}
          onLogout={requestLogout}
          onOpenSearch={canUseDiscovery ? () => setIsSearchOpen(true) : undefined}
          onOpenCreate={() => setIsCreateOpen(true)}
        />

        {/* Main Content Column */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative">
          {notifBanner && (
            <div
              role="status"
              className="mx-4 mt-2 px-3 py-2 bg-surface-card border border-accent/40 rounded-xl shadow-sm flex items-center justify-between gap-3 text-xs text-text"
            >
              <span className="truncate">{notifBanner.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => routeNotificationDestination(notifBanner.destination)}
                  data-track-exempt="disabled: notification banner quick route"
                  className="px-2.5 py-1 rounded-lg bg-accent text-bg font-semibold text-[11px]"
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => setNotifBanner(null)}
                  data-track-exempt="disabled: notification banner dismiss"
                  className="px-1.5 py-1 text-text-secondary hover:text-text"
                  aria-label="Dismiss notification"
                >
                  ×
                </button>
              </div>
            </div>
          )}
          {/* Error banner */}
          {(profileError || candidatesError) && (
            <div className="px-4 py-2 bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-medium border-b border-red-500/20 shrink-0">
              {profileError?.message ||
                candidatesError?.message ||
                'Something went wrong. Showing cached data.'}
            </div>
          )}

          {/* Active Screen View */}
          <main className="flex-1 overflow-hidden min-h-0 bg-bg">
            <AnimatePresence mode="wait">
              {appState === 'DISCOVERY' && matchingOn && hasDiscoveryAccess(userState) && (
              <motion.div
                key="discovery"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full"
              >
                <DiscoveryView
                  candidates={candidates}
                  category={discoveryCategory}
                  availableCategories={availableCategories}
                  onCategoryChange={setDiscoveryCategory}
                  loading={candidatesLoading}
                  error={candidatesError}
                  currentUser={currentUser}
                  onPass={handlePass}
                  onLike={handleLike}
                  onRetry={refreshCandidates}
                  onNavigateToProfile={() => setAppState('PROFILE')}
                  onOpenRequests={() => {
                    setAppState('MATCHES');
                    setOpenRequestsTrigger((n) => n + 1);
                  }}
                  onOpenArchives={() => {
                    setAppState('MATCHES');
                    setOpenArchivesTrigger((n) => n + 1);
                  }}
                  onMatched={async (matchId) => {
                    if (matchId) setActiveMatchId(matchId);
                    await refetchUserState();
                    setAppState('MATCHES');
                  }}
                />
              </motion.div>
            )}
            {appState === 'DISCOVERY' && !hasDiscoveryAccess(userState) && (
              <motion.div
                key="discovery-sneak-peek"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full"
              >
                <DiscoverySneakPeek />
              </motion.div>
            )}
            {appState === 'LIKES' && matchingOn && (
              <motion.div
                key="likes"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full"
              >
                <LikesYouView
                  onOpenRequests={() => {
                    setAppState('MATCHES');
                    setOpenRequestsTrigger((n) => n + 1);
                  }}
                  onOpenArchives={() => {
                    setAppState('MATCHES');
                    setOpenArchivesTrigger((n) => n + 1);
                  }}
                  onMatched={async (matchId) => {
                    if (matchId) setActiveMatchId(matchId);
                    await refetchUserState();
                    setAppState('MATCHES');
                  }}
                />
              </motion.div>
            )}
            {appState === 'MATCHING_INTRO' && !matchingOn && hasDiscoveryAccess(userState) && (
              <motion.div
                key="matching-intro"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full"
              >
                {/* Mounted exactly like DiscoveryView above: it is a locked preview of that screen. */}
                <MatchingIntroView
                  erasing={userState?.matching.status === 'ERASING'}
                  onTurnOn={showMatchingBuilder}
                  onHide={hideMatchingTab}
                />
              </motion.div>
            )}
            {appState === 'MATCHES' && (
              <motion.div
                key="chat"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full"
              >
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
                  onNavigateToDiscovery={canUseDiscovery ? () => setAppState('DISCOVERY') : undefined}
                  onOpenMatchingSettings={() => setAppState('SETTINGS')}
                  openRequestsTrigger={openRequestsTrigger}
                  openArchivesTrigger={openArchivesTrigger}
                  openMrOneHookTrigger={openMrOneHookTrigger}
                />
              </motion.div>
            )}
            {appState === 'PROFILE' && (
              <motion.div
                key="profile"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full overflow-y-auto bg-bg text-text"
              >
                <div className="max-w-3xl mx-auto p-4 sm:p-8">
                  <ProfileView
                    user={currentUser}
                    onSaved={refetchProfile}
                    onOpenSettings={() => setAppState('SETTINGS')}
                    openMatchingBuilder={openMatchingBuilder}
                    onMatchingBuilderOpened={() => setOpenMatchingBuilder(false)}
                    onMatchingChanged={async () => {
                      await Promise.all([refetchUserState(), refetchProfile()]);
                    }}
                  />
                </div>
              </motion.div>
            )}
            {appState === 'SETTINGS' && (
              <motion.div
                key="settings"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="h-full overflow-y-auto bg-bg text-text"
              >
                <div className="max-w-3xl mx-auto p-4 sm:p-8">
                  <SettingsView
                    user={currentUser}
                    onUpgrade={handleUpgrade}
                    upgrading={upgrading}
                    onVerified={refetchProfile}
                    onLogout={requestLogout}
                    onMatchingChanged={async () => {
                      await Promise.all([refetchUserState(), refetchProfile()]);
                    }}
                    onOpenMatchingProfile={showMatchingBuilder}
                    onOpenMrOneHookChat={() => {
                      autoSelectedHookRef.current = true;
                      setActiveMatchId(null);
                      setOpenMrOneHookTrigger((n) => n + 1);
                      setAppState('MATCHES');
                    }}
                    onNavigateToDiscovery={() => setAppState(defaultTabFor(userState))}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        {/* Instagram Mobile Bottom Tab Bar */}
        <BottomTabBar
          activeTab={appState}
          tabs={tabs}
          onTabChange={setAppState}
          likesCount={pendingLikesCount}
          unreadCount={appState === 'MATCHES' ? 0 : unreadChatCount}
          userPhoto={userPhoto}
          onOpenSearch={canUseDiscovery ? () => setIsSearchOpen(true) : undefined}
          onOpenCreate={() => setIsCreateOpen(true)}
        />
      </div>
    </div>

      {/* The sign-in page's footer (legal links), across the whole width under the sidebar and the
          content. Desktop only: on a phone the bottom tab bar is there. The main body row closes on
          the line above (the indentation inside it is off by one level); this sits in the app column.
          data-call-widget-floor: a minimized call widget stays above the footer. */}
      <div className="hidden md:block shrink-0 relative z-40" data-call-widget-floor="">
        <SiteFooter compact inApp />
      </div>

      <PasskeyUpdatePrompt userId={currentUser?.id} passkey={passkeyToUpdate} />

      {/* Modern Instagram Sliding Search Drawer (searches the discovery deck, so matching + Discovery tier only) */}
      {canUseDiscovery && (
        <SearchDrawer
          isOpen={isSearchOpen}
          onClose={() => setIsSearchOpen(false)}
          candidates={candidates}
          onSelectCandidate={() => {
            setAppState('DISCOVERY');
          }}
        />
      )}

      {/* Modern Instagram Create Post / Profile Modal */}
      <CreateModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onNavigateToProfile={() => setAppState('PROFILE')}
      />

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
            className="fixed inset-0 z-[60] bg-surface-card/95 backdrop-blur-sm flex items-center justify-center p-6 text-text"
          >
            <div className="max-w-sm w-full text-center space-y-6">
              <div className="w-16 h-16 border-2 border-accent rounded-full flex items-center justify-center mx-auto">
                <Lock className="w-6 h-6 text-text" aria-hidden="true" />
              </div>
              <div className="space-y-3">
                <h2 id="discovery-paused-title" className="text-xl font-semibold text-text">
                  {userState?.unarchiveReserved && (userState?.hooks?.length ?? 0) === 0
                    ? 'Waiting to Unarchive'
                    : 'You\u2019re Hooked'}
                </h2>
                <p className="text-sm text-text-secondary leading-relaxed">
                  {userState?.unarchiveReserved && (userState?.hooks?.length ?? 0) === 0
                    ? 'Your unarchive request reserves your connection slot while we wait for their answer. Discovery is paused so your focus stays clear.'
                    : capacity > 1
                      ? `You have ${capacity} hooks, the most your plan allows. Discovery is paused until one of them ends, and nobody sees you in theirs.`
                      : 'OneHook is about one connection at a time. Discovery is paused so you can focus on the person you’re already getting to know.'}
                </p>
              </div>
              <div className="space-y-2.5">
                <button
                  onClick={() => {
                    trackHookedStateView(HookedStateAction.GO_TO_CHAT);
                    setAppState('MATCHES');
                  }}
                  {...trackProps(UiElement.NAV_HOOKED_GO_TO_CHAT)}
                  className="w-full py-3 bg-accent text-bg text-sm font-semibold rounded-lg hover:opacity-90 transition-opacity cursor-pointer"
                >
                  Go to Messages
                </button>
                {userState?.subscriptionTier !== SubscriptionTier.INFINITY && (
                  <button
                    type="button"
                    disabled={upgrading}
                    onClick={handleUpgrade}
                    data-track-exempt="disabled: pending telemetry web parity for discovery hooked upgrade"
                    className="w-full py-2.5 border border-border text-xs font-semibold rounded-lg text-text hover:bg-surface-hover transition-colors disabled:opacity-50"
                  >
                    {upgrading ? 'Upgrading…' : 'Get Infinity for more hooks'}
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Background key recovery responder */}
      <KeyRecoveryResponder />

      {/* The Mr OneHook Pro screen, opened from the Mr OneHook chat and Settings */}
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
  );
}
