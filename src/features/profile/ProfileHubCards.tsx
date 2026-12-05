/**
 * Profile Hub cards & Mr.OneHook tab content (mirrors iOS `ProfileViewController`,
 * `ProfileMrOneHookTab`, `Wallet.swift`, and Invite flow).
 */
import { useEffect, useState } from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import {
  Archive,
  Check,
  Copy,
  Flower2,
  Gift,
  HelpCircle,
  Lock,
  MessageCircle,
  Share2,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { MrOneHookPlan } from 'onehook-mr-onehook-client';
import { ModalDialog } from '../../components/common/ModalDialog';
import { useOptionalToast } from '../../components/common/Toast';
import { errorMessage } from '../../lib/api-errors';
import { invitationMessage, svgToPng, type InvitationContent } from '../../lib/invitation';
import { InvitationCard, invitationCardSvg } from './InvitationCard';
import { IdentityApi } from '../../api/identity';
import { MatchingApi } from '../../api/matching';
import type { RoseQuota } from '../../api/rest';
import { useAppStore } from '../../store/app-store';
import {
  isWalletBoosting,
  refreshArchives,
  refreshWallet,
  totalRemainingArchives,
  useArchiveStore,
  useWalletStore,
} from '../../store/archive-store';
import { isMatchingOn } from '../../lib/app-mode';
import { openMrOneHookPro, useMrOneHookPro } from '../../store/mr-onehook-pro-store';
import { useMrOneHookPrefs } from '../../lib/mr-onehook-prefs';
import { ANNUAL_DISCOUNT_LABEL, MEMBERSHIP_TIERS, priceLabel, type BillingPeriod } from '../../config/membership.config';
import { SubscriptionTier } from '../../types';
import { WalletSheet } from '../discovery/WalletDialogs';
import { BillingPeriodSwitch, MembershipCompareModal } from './MembershipCompareModal';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

export function WalletTilesCard() {
  const userState = useAppStore((s) => s.userState);
  const matchingOn = isMatchingOn(userState);
  const wallet = useWalletStore((s) => s.wallet);
  const allowance = useArchiveStore((s) => s.list?.allowance);
  const [roses, setRoses] = useState<RoseQuota | null>(null);
  const [walletOpen, setWalletOpen] = useState<'archives' | 'boosts' | 'roses' | null>(null);

  useEffect(() => {
    void refreshWallet();
    if (matchingOn) {
      void refreshArchives();
      void MatchingApi.rosesRemaining()
        .then(setRoses)
        .catch(() => undefined);
    }
  }, [matchingOn]);

  const boosting = isWalletBoosting(wallet);
  const archivesAvailable = totalRemainingArchives(
    allowance ?? { planIncluded: 0, planUsed: 0, purchased: wallet?.archives ?? 0, includedLeft: 0, includedPerRefill: 0 }
  );
  const totalRoses = (roses?.remaining ?? 0) + (wallet?.roses ?? 0);

  return (
    <>
      <div className="bg-surface-card border border-border rounded-2xl p-5 space-y-3 text-text">
        <h3 className="text-[10px] uppercase tracking-[0.25em] font-black text-accent">
          Your Wallet
        </h3>
        <div className="grid grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => setWalletOpen('archives')}
            // TODO(telemetry-parity): switch to UiElement.PROFILE_WALLET_TILE once enabled on web.
            data-track-exempt="disabled: pending telemetry web parity enablement for profile.wallet_tile"
            className="p-3 rounded-xl border border-border bg-surface hover:bg-surface-hover text-left space-y-1 transition-colors cursor-pointer"
          >
            <Archive className={`${ICON_SECTION.section.rowIcon} text-accent`} aria-hidden="true" />
            <p className="text-lg font-bold leading-tight">{archivesAvailable}</p>
            <p className="text-[11px] text-text-secondary">Archives</p>
          </button>

          <button
            type="button"
            onClick={() => setWalletOpen('boosts')}
            data-track-exempt="disabled: pending telemetry web parity enablement for profile.wallet_tile"
            className={`p-3 rounded-xl border text-left space-y-1 transition-colors cursor-pointer ${
              boosting ? 'border-accent bg-accent/10' : 'border-border bg-surface hover:bg-surface-hover'
            }`}
          >
            <Zap className={`${ICON_SECTION.section.rowIcon} text-accent`} aria-hidden="true" />
            <p className="text-lg font-bold leading-tight">{wallet?.boosts ?? 0}</p>
            <p className="text-[11px] text-text-secondary">{boosting ? 'Boosting' : 'Boosts'}</p>
          </button>

          <button
            type="button"
            onClick={() => setWalletOpen('roses')}
            data-track-exempt="disabled: pending telemetry web parity enablement for profile.wallet_tile"
            className="p-3 rounded-xl border border-border bg-surface hover:bg-surface-hover text-left space-y-1 transition-colors cursor-pointer"
          >
            <Flower2 className={`${ICON_SECTION.section.rowIcon} text-rose-500`} aria-hidden="true" />
            <p className="text-lg font-bold leading-tight">{totalRoses}</p>
            <p className="text-[11px] text-text-secondary">Roses</p>
          </button>
        </div>
      </div>

      <WalletSheet
        open={Boolean(walletOpen)}
        initialSection={walletOpen ?? 'boosts'}
        onClose={() => setWalletOpen(null)}
      />
    </>
  );
}

type InviteSummary = {
  inviteCode: string;
  createdAt?: number;
  expiresAt: number;
  maxUses: number;
  usedCount: number;
  status: 'ACTIVE' | 'EXPIRING_SOON' | 'USED' | string;
};
type InviteAllowance = {
  canGenerate: boolean;
  blockedReason?: 'ACTIVE_INVITE' | 'MONTHLY_LIMIT' | string;
  nextAvailableAt?: number;
  usesPerInvite: number;
  validityDays: number;
};

const DAY_MS = 86_400_000;

/** "Expires in 3 days" / "Expires today" from an epoch-seconds end. */
export function inviteExpiryText(expiresAt: number, nowMs = Date.now()): string {
  const left = expiresAt * 1000 - nowMs;
  if (left < DAY_MS) {
    const hours = Math.floor(left / 3_600_000);
    if (hours < 1) return 'Expires in under an hour';
    return hours === 1 ? 'Expires in 1 hour' : `Expires in ${hours} hours`;
  }
  const days = Math.floor(left / DAY_MS);
  return days === 1 ? 'Expires in 1 day' : `Expires in ${days} days`;
}

/** Why "Create invite" is unavailable, and when it opens. */
export function inviteBlockedText(allowance: InviteAllowance): string {
  const when = allowance.nextAvailableAt
    ? new Date(allowance.nextAvailableAt * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : null;
  if (allowance.blockedReason === 'ACTIVE_INVITE') {
    return when
      ? `You can create your next invite once this one is used up or expires (by ${when}).`
      : 'You can create your next invite once this one is used up or expires.';
  }
  return when ? `You've used this month's invite. Your next one opens on ${when}.` : "You've used this month's invite.";
}

const peopleText = (n: number) => (n === 1 ? '1 person' : `${n} people`);

export function InviteFriendCard({ userId, inviterName = '' }: { userId: string; initialCode?: string; inviterName?: string }) {
  const { showToast } = useOptionalToast();
  const firstName = inviterName.trim().split(/\s+/)[0] ?? '';
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  const [allowance, setAllowance] = useState<InviteAllowance | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);

  const load = async () => {
    try {
      const res = (await IdentityApi.listMyInvites()) as { invites?: InviteSummary[]; allowance?: InviteAllowance };
      setInvites(res.invites ?? []);
      setAllowance(res.allowance ?? null);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  };

  useEffect(() => {
    void load();
  }, [userId]);

  const contentFor = (inv: InviteSummary): InvitationContent => ({
    code: inv.inviteCode,
    inviterName: firstName,
    expiresAt: inv.expiresAt,
    maxUses: inv.maxUses,
    usedCount: inv.usedCount,
  });

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      showToast('Invite code copied.', 'success');
    } catch {
      showToast(`Your invite code: ${code}`, 'info');
    }
  };

  /**
   * Shares the invitation card (a premium image with the code, deadline and OneHook's best features) and
   * the message. Where the browser can't share files, the card is downloaded and the message copied.
   */
  const share = async (inv: InviteSummary) => {
    const content = contentFor(inv);
    const text = invitationMessage(content);
    let file: File | null = null;
    try {
      const png = await svgToPng(invitationCardSvg(content));
      file = new File([png], 'onehook-invitation.png', { type: 'image/png' });
    } catch {
      file = null;
    }
    if (typeof navigator.share === 'function') {
      const withFile = file ? { files: [file], text, title: "You're invited to OneHook" } : null;
      try {
        if (withFile && (!navigator.canShare || navigator.canShare(withFile))) {
          await navigator.share(withFile);
        } else {
          await navigator.share({ title: "You're invited to OneHook", text });
        }
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    if (file) {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'onehook-invitation.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast(file ? 'Card downloaded and invite message copied. Send them both.' : 'Invite message copied.', 'success');
    } catch {
      showToast(`Invite code: ${inv.inviteCode}`, 'info');
    }
  };

  const create = async () => {
    setCreating(true);
    try {
      const res = (await IdentityApi.generateInvite(userId)) as { inviteCode?: string };
      await load();
      if (res.inviteCode) showToast('Invite created. Share it with someone thoughtful.', 'success');
    } catch (err) {
      await load();
      showToast(errorMessage(err, 'Could not create an invite right now.'), 'error');
    } finally {
      setCreating(false);
    }
  };

  return (
    <section
      aria-labelledby="invites-title"
      className="bg-surface-card border border-border rounded-2xl p-5 space-y-4 text-text"
    >
      <div className="flex items-start gap-3">
        <span className="w-10 h-10 rounded-xl bg-accent/10 text-accent flex items-center justify-center shrink-0">
          <Gift className={ICON_SECTION.header.icon} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id="invites-title" className="text-sm font-bold text-text">
            Invite a friend
          </h3>
          <p className="text-xs text-text-secondary">
            {allowance
              ? `One invite a month. Each lets ${peopleText(allowance.usesPerInvite)} join on your plan and lasts ${allowance.validityDays} days.`
              : 'OneHook is invite-only. Share an invite with someone thoughtful.'}
          </p>
        </div>
      </div>

      {loadFailed ? (
        <p role="alert" className="text-xs text-text-secondary">
          Couldn't load your invites.{' '}
          <button
            type="button"
            onClick={() => void load()}
            data-track-exempt="duplicate: retry of the invite list load; no new user intent"
            className="underline font-semibold cursor-pointer"
          >
            Try again
          </button>
        </p>
      ) : null}

      {(() => {
        const featured = invites?.find((inv) => inv.status !== 'USED');
        return featured ? (
          <figure className="space-y-2">
            <InvitationCard content={contentFor(featured)} width={320} className="w-full max-w-[320px] h-auto mx-auto rounded-2xl shadow-lg" />
            <figcaption className="text-[11px] text-text-secondary text-center">
              This is the card your friend receives when you share.
            </figcaption>
          </figure>
        ) : null;
      })()}

      {invites && invites.length > 0 ? (
        <ul className="space-y-2" aria-label="Your invites">
          {invites.map((inv) => {
            const used = inv.status === 'USED';
            const soon = inv.status === 'EXPIRING_SOON';
            const tone = used
              ? 'border-green-500/40 bg-green-500/5'
              : soon
                ? 'border-red-500/50 bg-red-500/5'
                : 'border-border bg-surface';
            const badge = used
              ? { text: 'Used', cls: 'bg-green-500/15 text-green-700 dark:text-green-400' }
              : soon
                ? { text: 'Expiring soon', cls: 'bg-red-500/15 text-red-700 dark:text-red-400' }
                : { text: 'Active', cls: 'bg-accent/10 text-accent' };
            return (
              <li key={inv.inviteCode} className={`rounded-xl border p-3 space-y-2 ${tone}`} data-invite-status={inv.status}>
                <div className="flex items-center justify-between gap-2">
                  <code className="text-xs font-mono truncate min-w-0" title={inv.inviteCode}>
                    {inv.inviteCode}
                  </code>
                  <span className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full shrink-0 ${badge.cls}`}>
                    {badge.text}
                  </span>
                </div>
                <p className="text-xs text-text-secondary">
                  {used
                    ? `All ${inv.maxUses} used`
                    : `${inv.usedCount} of ${inv.maxUses} used · ${inviteExpiryText(inv.expiresAt)}`}
                </p>
                {!used ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void copy(inv.inviteCode)}
                      {...trackProps(UiElement.PROFILE_INVITE_CODE_COPY)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-surface hover:bg-surface-hover text-xs font-semibold cursor-pointer"
                    >
                      <Copy className={ICON_SECTION.section.actionIcon} aria-hidden="true" /> Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => void share(inv)}
                      {...trackProps(UiElement.PROFILE_INVITE_CODE_SHARE)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 cursor-pointer"
                    >
                      <Share2 className={ICON_SECTION.section.actionIcon} aria-hidden="true" /> Share
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {allowance?.canGenerate ? (
        <button
          type="button"
          disabled={creating}
          onClick={() => void create()}
          {...trackProps(UiElement.PROFILE_INVITE_CREATE)}
          className="w-full py-2.5 px-4 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          {creating ? 'Creating…' : "Create this month's invite"}
        </button>
      ) : allowance ? (
        <p className="text-xs text-text-secondary">{inviteBlockedText(allowance)}</p>
      ) : null}
    </section>
  );
}

export function MembershipSummaryCard() {
  const userState = useAppStore((s) => s.userState);
  const tierWire = userState?.subscriptionTier ?? SubscriptionTier.MUST;
  const currentMeta = MEMBERSHIP_TIERS.find((t) => t.wire === tierWire) ?? MEMBERSHIP_TIERS[0];
  const [period, setPeriod] = useState<BillingPeriod>('annual');
  const [compareOpen, setCompareOpen] = useState(false);

  return (
    <>
      <div className="bg-surface-card border border-border rounded-2xl p-5 space-y-4 text-text">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="space-y-1">
            <span className="text-[10px] uppercase tracking-[0.25em] font-black text-accent block">
              Membership · {subscriptionTierDisplayName(tierWire)}
            </span>
            <h3 className="text-base font-serif italic font-bold text-text">{currentMeta.headline}</h3>
            <p className="text-xs text-text-secondary">
              {priceLabel(currentMeta, period)} · {ANNUAL_DISCOUNT_LABEL}
            </p>
          </div>
          <BillingPeriodSwitch value={period} onChange={setPeriod} />
        </div>

        <button
          type="button"
          onClick={() => setCompareOpen(true)}
          {...trackProps(UiElement.PROFILE_UPGRADE_OPEN)}
          className="w-full py-2.5 px-4 rounded-xl border border-accent/40 text-xs font-semibold text-accent hover:bg-accent/5 transition-colors cursor-pointer"
        >
          Compare plans &amp; refresh membership
        </button>
      </div>

      <MembershipCompareModal open={compareOpen} onClose={() => setCompareOpen(false)} />
    </>
  );
}

export function ProfileMrOneHookTabCard({
  userId,
  onOpenChat,
}: {
  userId: string;
  onOpenChat: () => void;
}) {
  const pro = useMrOneHookPro(userId);
  const [prefs, setPref] = useMrOneHookPrefs(userId);
  const [tourOpen, setTourOpen] = useState(false);
  const isPro = pro.plan === MrOneHookPlan.PRO;

  return (
    <>
      <div className="space-y-6">
        <div className="bg-surface-card border border-border rounded-2xl p-6 space-y-4 text-text">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1">
              <span className="text-[10px] uppercase tracking-[0.25em] font-black text-accent flex items-center gap-1.5">
                <Sparkles className={ICON_SECTION.section.headingIcon} aria-hidden="true" /> Mr.OneHook AI
              </span>
              <h3 className="text-lg font-serif italic font-bold text-text">
                {isPro ? 'Mr OneHook Pro active' : 'Free plan'}
              </h3>
              <p className="text-xs text-text-secondary">
                {isPro
                  ? 'Unlimited messages · 3 saved chats · Photos, PDFs & voice context'
                  : '10 messages per day · 1 saved chat'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenChat}
                // TODO(telemetry-parity): switch to UiElement.PROFILE_MR_ONEHOOK_CHAT_OPEN once enabled on web.
                data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_chat_open"
                className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 cursor-pointer"
              >
                <MessageCircle className={ICON_SECTION.section.actionIcon} /> Open chat
              </button>
              <button
                type="button"
                onClick={() => setTourOpen(true)}
                aria-label="How Mr.OneHook works"
                // TODO(telemetry-parity): switch to UiElement.PROFILE_MR_ONEHOOK_TOUR_OPEN once enabled on web.
                data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_tour_open"
                className="w-8 h-8 flex items-center justify-center rounded-xl border border-border hover:bg-surface-hover text-text-secondary cursor-pointer"
              >
                <HelpCircle className={ICON_SECTION.section.rowIcon} />
              </button>
            </div>
          </div>

          {pro.proVisible && (
            <button
              type="button"
              onClick={openMrOneHookPro}
              {...trackProps(UiElement.PROFILE_MR_ONEHOOK_PRO_OPEN)}
              className="w-full py-2.5 rounded-xl border border-accent/40 text-xs font-semibold text-accent hover:bg-accent/5 cursor-pointer"
            >
              {isPro ? 'Manage Mr OneHook Pro' : 'Upgrade to Mr OneHook Pro'}
            </button>
          )}
        </div>

        {/* On-device preferences */}
        <div className="bg-surface-card border border-border rounded-2xl p-6 space-y-4 text-text">
          <h4 className="text-[10px] uppercase tracking-[0.25em] font-black text-accent">
            On-Device Controls
          </h4>

          <label
            // TODO(telemetry-parity): switch to UiElement.PROFILE_MR_ONEHOOK_SETTING_TOGGLE once enabled on web.
            data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_setting_toggle"
            className="flex items-start justify-between gap-4 cursor-pointer"
          >
            <div>
              <span className="text-sm font-medium block">Offer &ldquo;Ask Mr.OneHook&rdquo; in message menus</span>
              <span className="text-xs text-text-secondary">
                Show a shortcut to select messages or files right inside match conversations.
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.asksInMessageMenus}
              onChange={(e) => setPref('asksInMessageMenus', e.target.checked)}
              className="w-5 h-5 accent-accent shrink-0 mt-0.5"
            />
          </label>

          <label
            data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_setting_toggle"
            className="flex items-start justify-between gap-4 pt-3 border-t border-border cursor-pointer"
          >
            <div>
              <span className="text-sm font-medium block">Search encrypted chats on request</span>
              <span className="text-xs text-text-secondary">
                When off, Mr.OneHook won&rsquo;t ask to inspect local excerpts even when discussing a connection.
              </span>
            </div>
            <input
              type="checkbox"
              checked={prefs.answersContextRequests}
              onChange={(e) => setPref('answersContextRequests', e.target.checked)}
              className="w-5 h-5 accent-accent shrink-0 mt-0.5"
            />
          </label>
        </div>

        {/* Privacy explanation */}
        <div className="bg-surface border border-border rounded-2xl p-5 flex items-start gap-3 text-xs text-text-secondary leading-relaxed">
          <Lock className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-hidden="true" />
          <p>
            Match conversations are end-to-end encrypted on your devices. Excerpts only reach Mr.OneHook when you review and confirm each message, and are never stored in the conversation.
          </p>
        </div>
      </div>

      <ModalDialog open={tourOpen} onClose={() => setTourOpen(false)} label="How Mr.OneHook works" className="max-w-md w-full">
        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-serif italic font-bold text-text flex items-center gap-2">
              <Sparkles className={`${ICON_SECTION.modalHeader.icon} text-accent`} /> How Mr.OneHook works
            </h3>
            <button
              type="button"
              onClick={() => setTourOpen(false)}
              aria-label="Close"
              {...trackProps(UiElement.SHARED_ALERT_DISMISS, { action: 'dismiss' })}
              className={ICON_SECTION.modalHeader.button}
            >
              <X className={ICON_SECTION.modalHeader.icon} />
            </button>
          </div>
          <ul className="space-y-3 text-xs text-text-secondary">
            <li className="flex items-start gap-2">
              <Check className="w-4 h-4 text-accent shrink-0 mt-0.5" />
              <span>Ask product questions, get conversation openers, or bounce date ideas anytime.</span>
            </li>
            <li className="flex items-start gap-2">
              <Check className="w-4 h-4 text-accent shrink-0 mt-0.5" />
              <span>In match-scoped mode, you approve every message or file before it leaves this device.</span>
            </li>
            <li className="flex items-start gap-2">
              <Check className="w-4 h-4 text-accent shrink-0 mt-0.5" />
              <span>Respect peers&rsquo; privacy: if a match disables Mr.OneHook context sharing, only your side can be referenced.</span>
            </li>
          </ul>
        </div>
      </ModalDialog>
    </>
  );
}
