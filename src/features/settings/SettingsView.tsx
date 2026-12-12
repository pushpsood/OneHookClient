import { lazy, Suspense, useState, type ReactNode } from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { MOST_POPULAR_TIER } from '../../config/membership.config';
import { useActivatingMembershipPoll, useMrOneHookPro } from '../../store/mr-onehook-pro-store';
import { buildProScreenModel } from '../../lib/mr-onehook-pro';
import { motion } from 'motion/react';
import { SlidersHorizontal, UserCog, Sparkles, LogOut, Heart, ShieldBan, HelpCircle } from 'lucide-react';
import type { UserProfile } from '../../types';
import { isPaidTier, useAppStore } from '../../store/app-store';
import { AppearanceCard } from '../../components/profile/AppearanceCard';
import { AccountSettingsCard } from '../../components/profile/AccountSettingsCard';
import { DeviceManagementCard } from '../../components/profile/DeviceManagementCard';
import { SignOutOthersCard } from '../../components/profile/SignOutOthersCard';
import { SetPasswordCard } from '../../components/profile/SetPasswordCard';
import { SafetyBlockedDialog } from '../profile/SafetyBlockedDialog';
import { AccountRecoveryCard } from '../profile/ProfileAccountRows';
import {
  InviteFriendCard,
  MembershipSummaryCard,
  ProfileMrOneHookTabCard,
  WalletTilesCard,
} from '../profile/ProfileHubCards';
import { ChatIntroStoriesDialog } from '../../components/chat/ChatOverlays';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { MatchingSettingsCard } from './MatchingSettingsCard';
import { MatchingTabToggleCard } from './MatchingTabToggleCard';
import { isMatchingOn } from '../../lib/app-mode';
import { ICON_SECTION } from '../../lib/icon-tokens';

const LivenessVerification = lazy(() =>
  import('../../components/profile/LivenessVerification').then((module) => ({
    default: module.LivenessVerification,
  }))
);

/**
 * iOS-style Settings surface. Everything that is NOT part of a member's public-facing profile lives
 * here, grouped into three sections — General, Account, and OneHook AI — mirroring the mobile app.
 * The Profile tab is kept strictly to profile content (photos, prompts, basics, lifestyle & match
 * preferences); this view owns appearance, account/security, membership and AI personalization.
 */
export function SettingsView({
  user,
  onUpgrade,
  upgrading,
  onVerified,
  onLogout,
  onMatchingChanged,
  onOpenMatchingProfile,
  onOpenMrOneHookChat,
  onNavigateToDiscovery,
}: {
  user: UserProfile;
  onUpgrade?: () => void;
  upgrading?: boolean;
  onVerified?: () => void;
  onLogout?: () => void;
  /** Re-read the state and profile after matching is turned on or off. */
  onMatchingChanged?: () => Promise<void> | void;
  /** Open the matching profile editor (Profile tab). */
  onOpenMatchingProfile?: () => void;
  /** Open the Mr.OneHook conversation in the Chat tab. */
  onOpenMrOneHookChat?: () => void;
  /** Navigate to Discover when triggered from walkthrough story controls. */
  onNavigateToDiscovery?: () => void;
}) {
  const { userState } = useAppStore();
  const matchingOn = isMatchingOn(userState);
  const paid = useAppStore(isPaidTier);
  const tierLabel = userState?.subscriptionTier
    ? subscriptionTierDisplayName(userState.subscriptionTier)
    : '—';
  const pro = useMrOneHookPro(user.id);
  const activating = Boolean(userState?.pendingSubscriptionTier);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [chatTourOpen, setChatTourOpen] = useState(false);
  useActivatingMembershipPoll(activating, user.id);
  const proSummary = pro.status
    ? buildProScreenModel(pro.status, {
        membershipEndsAt: userState?.membershipEndsAt,
        pendingUpgrade: activating,
        tierName: userState?.subscriptionTier ? subscriptionTierDisplayName(userState.subscriptionTier) : undefined,
      }).summary
    : undefined;

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      className="max-w-4xl mx-auto space-y-12 pb-24"
    >
      <header className="pt-4 space-y-1">
        <h1 className="text-2xl font-bold text-text">Settings</h1>
        <p className="text-sm text-text-secondary">
          Manage how OneHook looks, matching, your account and security, and your OneHook AI experience.
        </p>
      </header>

      {/* ── General ─────────────────────────────────────────────── */}
      <SettingsSection
        icon={<SlidersHorizontal className={ICON_SECTION.section.headingIcon} />}
        title="General"
        description="Appearance and app-wide preferences."
      >
        <AppearanceCard />
        {/* The Matching tab exists only while matching is not ON (lib/app-mode.ts). */}
        {userState != null && !isMatchingOn(userState) && (
          <MatchingTabToggleCard hidden={userState.matchingTabHidden} />
        )}
        <InviteFriendCard userId={user.id} inviterName={user.displayName || user.name || ''} />
        <div className="bg-surface-card border border-border rounded-2xl p-6 flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <HelpCircle className={`${ICON_SECTION.section.rowIcon} text-accent mt-0.5 shrink-0`} aria-hidden="true" />
            <div>
              <div className="text-sm font-medium text-text">How OneHook works</div>
              <p className="text-xs text-text-secondary mt-0.5">
                Revisit the walkthrough on one connection at a time, encryption, and requests.
              </p>
            </div>
          </div>
          {/* TODO(telemetry-parity): promote profile.chat_tour_open to include "web" in telemetry catalog */}
          <button
            type="button"
            onClick={() => setChatTourOpen(true)}
            data-track-exempt="disabled: pending telemetry web parity enablement for profile.chat_tour_open"
            className="px-4 py-2 border border-border rounded-xl text-xs font-semibold text-text hover:bg-surface-hover shrink-0 cursor-pointer"
          >
            Open tour
          </button>
        </div>
        <ChatIntroStoriesDialog
          open={chatTourOpen}
          onClose={() => setChatTourOpen(false)}
          onExploreDiscover={() => {
            setChatTourOpen(false);
            onNavigateToDiscovery?.();
          }}
          onAddByUsername={() => {
            setChatTourOpen(false);
            onOpenMrOneHookChat?.();
          }}
        />
      </SettingsSection>

      {/* ── Matching (optional; chat works without it) ──────────── */}
      <SettingsSection
        icon={<Heart className={ICON_SECTION.section.headingIcon} />}
        title="Matching"
        description="Find someone new in Discover. Optional: your chats work without it."
      >
        <MatchingSettingsCard
          user={user}
          userState={userState}
          onChanged={async () => {
            await onMatchingChanged?.();
          }}
          onOpenMatchingProfile={onOpenMatchingProfile}
        />
      </SettingsSection>

      {/* ── Account ─────────────────────────────────────────────── */}
      <SettingsSection
        icon={<UserCog className={ICON_SECTION.section.headingIcon} />}
        title="Account"
        description="Membership, sign-in methods, security, devices, and verification."
      >
        {/* Membership */}
        <div className="bg-surface-card border border-border p-6 rounded-2xl space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-base font-bold text-text">Membership</h3>
              <p className="text-xs text-text-secondary">
                Your current plan determines connections, read receipts, and more.
              </p>
            </div>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-surface border border-border text-text-secondary">
              {tierLabel}
            </span>
          </div>
          {userState != null && !paid && (
            <button
              onClick={onUpgrade}
              disabled={upgrading}
              {...trackProps(UiElement.PROFILE_UPGRADE_OPEN)}
              className="w-full py-4 bg-accent text-bg text-[11px] font-black uppercase tracking-[0.4em] hover:scale-[1.01] transition-all disabled:opacity-40 rounded-xl"
            >
              {upgrading ? 'Upgrading…' : `Upgrade to ${MOST_POPULAR_TIER.displayName}`}
            </button>
          )}
        </div>

        {matchingOn && <WalletTilesCard />}
        {matchingOn && <MembershipSummaryCard />}

        <AccountSettingsCard />
        <SetPasswordCard />
        <DeviceManagementCard />
        <AccountRecoveryCard userId={user.id} />

        {/* Verification marks the MATCHING profile (Profile writes `verified` on that item), so it is
            offered once the member has one. */}
        {user.matchingStatus && (
          <Suspense fallback={null}>
            <LivenessVerification
              userId={user.id}
              verified={Boolean(user.verified)}
              onVerified={onVerified}
            />
          </Suspense>
        )}

        {/* Safety & Blocked Accounts */}
        <div className="bg-surface-card border border-border p-6 rounded-2xl flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldBan className={`${ICON_SECTION.section.rowIcon} text-text-secondary mt-0.5`} />
            <div>
              <div className="text-sm font-medium text-text">Blocked accounts</div>
              <p className="text-xs text-text-secondary mt-0.5">
                Review people you&rsquo;ve blocked and unblock them if you change your mind.
              </p>
            </div>
          </div>
          {/* TODO(telemetry-parity): promote settings.safety_open to include "web" in telemetry catalog */}
          <button
            type="button"
            onClick={() => setBlockedOpen(true)}
            data-track-exempt="disabled: pending telemetry web parity enablement for settings.safety_open"
            className="px-4 py-2 border border-border rounded-xl text-xs font-medium text-text hover:bg-surface-hover shrink-0"
          >
            Manage
          </button>
        </div>

        {blockedOpen && <SafetyBlockedDialog open={blockedOpen} onClose={() => setBlockedOpen(false)} />}

        {/* Sign out of every other device (this browser stays signed in). */}
        <SignOutOthersCard />

        {/* Sign out */}
        {onLogout && (
          <div className="bg-surface-card border border-border p-6 rounded-2xl">
            <button
              onClick={onLogout}
              {...trackProps(UiElement.SETTINGS_SIGN_OUT)}
              className="w-full py-3 flex items-center justify-center gap-2 border border-border rounded-xl text-sm font-semibold text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer"
            >
              <LogOut className={ICON_SECTION.section.rowIcon} /> Log out
            </button>
          </div>
        )}
      </SettingsSection>

      {/* ── OneHook AI ──────────────────────────────────────────── */}
      <SettingsSection
        icon={<Sparkles className={ICON_SECTION.section.headingIcon} />}
        title="OneHook AI"
        description="Mr OneHook, your AI companion, and how OneHook personalizes your experience."
      >
        <ProfileMrOneHookTabCard
          userId={user.id}
          onOpenChat={onOpenMrOneHookChat}
          activating={activating}
          proSummary={proSummary}
          showPersonalization
        />
      </SettingsSection>
    </motion.div>
  );
}

function SettingsSection({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div className="flex items-center gap-3 px-1">
        <span className="w-8 h-8 rounded-xl bg-surface border border-border flex items-center justify-center text-accent">
          {icon}
        </span>
        <div>
          <h2 className="text-[11px] uppercase tracking-[0.3em] font-black text-accent">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-text-secondary">{description}</p>}
        </div>
      </div>
      <div className="space-y-6">{children}</div>
    </section>
  );
}
