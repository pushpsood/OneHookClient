import { lazy, Suspense, useState, type ReactNode } from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { config } from '../../utils/env.config';
import { MOST_POPULAR_TIER } from '../../config/membership.config';
import { useActivatingMembershipPoll, useMrOneHookPro } from '../../store/mr-onehook-pro-store';
import { buildProScreenModel } from '../../lib/mr-onehook-pro';
import { HeaderSlot } from '../../app/HeaderSlot';
import { HeaderSelect } from '../../components/common/HeaderSelect';
import { SlidersHorizontal, UserCog, Sparkles, LogOut, ShieldBan, HelpCircle, Lock } from 'lucide-react';
import type { UserProfile } from '../../types';
import { isPaidTier, useAppStore } from '../../store/app-store';
import { AppearanceCard } from '../../components/profile/AppearanceCard';
import { AccountSettingsCard } from '../../components/profile/AccountSettingsCard';
import { DeviceManagementCard } from '../../components/profile/DeviceManagementCard';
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
import { UiElement, trackProps, matchingTimingAllowed, setMatchingTiming } from '../../lib/analytics/analytics';
import { MatchingSettingsCard } from './MatchingSettingsCard';
import { MatchingTabToggleCard } from './MatchingTabToggleCard';
import { ResearchConsentCard } from '../research/ResearchConsentCard';
import { hasDiscoveryAccess, isMatchingOn } from '../../lib/app-mode';
import { ICON_SECTION } from '../../lib/icon-tokens';

function MatchingTimingSwitch() {
  const [checked, setChecked] = useState(matchingTimingAllowed);
  return <div className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-surface-card p-6">
    <div>
      <h3 id="timing-label" className="font-bold text-text">Share matching load times</h3>
      <p id="timing-note" className="text-xs text-text-secondary">
        Help improve Discover, Search and Likes on this device. Share load times, including photo loading, and result types without names,
        profile details or search text. You can turn this off at any time.
      </p>
    </div>
    <button type="button" role="switch" aria-labelledby="timing-label" aria-describedby="timing-note" aria-checked={checked}
      className="min-h-11 min-w-14 rounded-full border border-border px-3 font-semibold text-text"
      onClick={() => setChecked(setMatchingTiming(!checked))}
      {...trackProps(UiElement.SETTINGS_MATCHING_TIMING_TOGGLE, { action: 'toggle', value: checked ? 'off' : 'on' })}>
      {checked ? 'On' : 'Off'}
    </button>
  </div>;
}

const LivenessVerification = lazy(() =>
  import('../../components/profile/LivenessVerification').then((module) => ({
    default: module.LivenessVerification,
  }))
);

export type SettingsSectionId = 'general' | 'account' | 'privacy' | 'mr_onehook';

const SETTINGS_TABS: ReadonlyArray<{
  id: SettingsSectionId;
  label: string;
  icon: typeof SlidersHorizontal;
}> = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'account', label: 'Account', icon: UserCog },
  { id: 'privacy', label: 'Privacy', icon: Lock },
  { id: 'mr_onehook', label: 'Mr.OneHook', icon: Sparkles },
];

function SettingsNavigation({
  active,
  onChange,
}: {
  active: SettingsSectionId;
  onChange: (section: SettingsSectionId) => void;
}) {
  const current = SETTINGS_TABS.find((tab) => tab.id === active)!;
  return (
    <HeaderSlot id="topbar-center-slot">
      <div
        role="tablist"
        aria-label="Settings sections"
        className="hidden @min-[30rem]:flex items-center justify-center gap-5"
      >
        {SETTINGS_TABS.map(({ id, label, icon: Icon }, index) => (
          <button
            key={id}
            id={`settings-tab-${id}`}
            type="button"
            role="tab"
            tabIndex={active === id ? 0 : -1}
            aria-selected={active === id}
            aria-controls={`settings-panel-${id}`}
            onClick={() => onChange(id)}
            onKeyDown={(event) => {
              const count = SETTINGS_TABS.length;
              const target: Record<string, number> = {
                ArrowRight: (index + 1) % count,
                ArrowLeft: (index + count - 1) % count,
                Home: 0,
                End: count - 1,
              };
              if (!(event.key in target)) return;
              event.preventDefault();
              const next = SETTINGS_TABS[target[event.key]].id;
              onChange(next);
              document.getElementById(`settings-tab-${next}`)?.focus();
            }}
            data-track-exempt="disabled: local client settings section selector tab (no web catalog element)"
            className="flex h-14 cursor-pointer items-center gap-1.5 border-b-2 border-transparent px-1 pt-0.5 text-sm font-medium text-text-secondary transition-colors hover:text-text focus-visible:outline-offset-[-4px] aria-selected:border-accent aria-selected:font-semibold aria-selected:text-text"
          >
            <Icon className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <HeaderSelect
        label="Settings section"
        className="@min-[30rem]:hidden text-sm font-semibold text-text"
        value={active}
        onChange={(value) => onChange(value as SettingsSectionId)}
        display={
          <>
            <current.icon className="size-4 @min-[11rem]:hidden @min-[13rem]:block" />
            <span className="hidden @min-[11rem]:inline">{current.label}</span>
          </>
        }
      >
        {SETTINGS_TABS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </HeaderSelect>
    </HeaderSlot>
  );
}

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
  initialSection = 'general',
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
  /** Initial section shown (primarily for tests or deep links). */
  initialSection?: SettingsSectionId;
}) {
  const { userState } = useAppStore();
  const matchingOn = isMatchingOn(userState);
  const discoveryEligible = hasDiscoveryAccess(userState);
  const paid = useAppStore(isPaidTier);
  const tierLabel = userState?.subscriptionTier
    ? subscriptionTierDisplayName(userState.subscriptionTier)
    : '—';
  const pro = useMrOneHookPro(user.id);
  const activating = Boolean(userState?.pendingSubscriptionTier);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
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
    <div className="flex h-full min-h-0 flex-col">
      <h1 className="sr-only">Settings</h1>
      <SettingsNavigation active={activeSection} onChange={setActiveSection} />

      {/* ── General ─────────────────────────────────────────────── */}
      {activeSection === 'general' && (
        <SettingsSection
          panelId="settings-panel-general"
          labelledBy="settings-tab-general"
          icon={<SlidersHorizontal className={ICON_SECTION.section.headingIcon} />}
          title="General"
          description="Appearance, discovery mode, invites, and chat walkthrough."
        >
          <AppearanceCard />
          {/* The Matching preview tab exists only while eligible, matching is off, and not hidden. */}
          {userState != null && !matchingOn && discoveryEligible && (
            <MatchingTabToggleCard hidden={userState.matchingTabHidden} />
          )}
          <MatchingSettingsCard
            user={user}
            userState={userState}
            onChanged={async () => {
              await onMatchingChanged?.();
            }}
            onOpenMatchingProfile={onOpenMatchingProfile}
          />
          <InviteFriendCard userId={user.id} inviterName={user.displayName || user.name || ''} />
          <div className="bg-surface-card border border-border rounded-2xl p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-[min(100%,9rem)] flex-1">
              <HelpCircle className={`${ICON_SECTION.section.rowIcon} text-accent mt-0.5 shrink-0`} aria-hidden="true" />
              <div className="min-w-0">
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
      )}

      {/* ── Account ─────────────────────────────────────────────── */}
      {activeSection === 'account' && (
        <SettingsSection
          panelId="settings-panel-account"
          labelledBy="settings-tab-account"
          icon={<UserCog className={ICON_SECTION.section.headingIcon} />}
          title="Account"
          description="Membership, sign-in methods, security, devices, and verification."
        >
        {/* Membership */}
        <div className="bg-surface-card border border-border p-4 sm:p-6 rounded-2xl space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <h3 className="text-base font-bold text-text">Membership</h3>
              <p className="text-xs text-text-secondary">
                Your current plan determines connections, read receipts, and more.
              </p>
            </div>
            <span className="shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full bg-surface border border-border text-text-secondary">
              {tierLabel}
            </span>
          </div>
          {userState != null && !paid && (
            <button
              onClick={onUpgrade}
              disabled={upgrading}
              {...trackProps(UiElement.PROFILE_UPGRADE_OPEN)}
              className="w-full py-4 bg-accent text-bg text-[11px] font-black uppercase tracking-[0.2em] sm:tracking-[0.4em] hover:scale-[1.01] transition-all disabled:opacity-40 rounded-xl"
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
        {user.matchingStatus && userState?.matching.status !== 'ERASING' && (
          <Suspense fallback={null}>
            <LivenessVerification
              key={[user.id, user.avatarKey].join(':')}
              userId={user.id}
              verified={Boolean(user.avatarKey && user.verified)}
              onVerified={onVerified}
            />
          </Suspense>
        )}

        {/* Safety & Blocked Accounts */}
        <div className="bg-surface-card border border-border p-4 sm:p-6 rounded-2xl flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-[min(100%,9rem)] flex-1">
            <ShieldBan className={`${ICON_SECTION.section.rowIcon} text-text-secondary mt-0.5 shrink-0`} />
            <div className="min-w-0">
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
      )}

      {/* ── Privacy ─────────────────────────────────────────────── */}
      {activeSection === 'privacy' && (
        <SettingsSection
          panelId="settings-panel-privacy"
          labelledBy="settings-tab-privacy"
          icon={<Lock className={ICON_SECTION.section.headingIcon} />}
          title="Privacy"
          description="Research and load time reports are separate choices. Both start off."
        >
          <ResearchConsentCard />
          {config.matchingTiming && <MatchingTimingSwitch />}
        </SettingsSection>
      )}

      {/* ── Mr.OneHook ──────────────────────────────────────────── */}
      {activeSection === 'mr_onehook' && (
        <SettingsSection
          panelId="settings-panel-mr_onehook"
          labelledBy="settings-tab-mr_onehook"
          icon={<Sparkles className={ICON_SECTION.section.headingIcon} />}
          title="Mr.OneHook"
          description="Mr.OneHook, your AI companion, and how OneHook personalizes your experience."
        >
          <ProfileMrOneHookTabCard
            userId={user.id}
            onOpenChat={onOpenMrOneHookChat}
            activating={activating}
            proSummary={proSummary}
            showPersonalization
          />
        </SettingsSection>
      )}
    </div>
  );
}

function SettingsSection({
  panelId,
  labelledBy,
  icon,
  title,
  description,
  children,
}: {
  panelId: string;
  labelledBy: string;
  icon: ReactNode;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section id={panelId} role="tabpanel" aria-labelledby={labelledBy} className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-5 sm:px-8 sm:py-7">
        <span className="flex items-center justify-center text-accent shrink-0">
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight text-text">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-text-secondary">{description}</p>}
        </div>
      </div>
      <div className="mx-auto max-w-3xl space-y-4 px-4 pb-8 sm:px-8">{children}</div>
    </section>
  );
}
