/**
 * Profile Hub cards & Mr.OneHook tab content (mirrors iOS `ProfileViewController`,
 * `ProfileMrOneHookTab`, `Wallet.swift`, and Invite flow).
 */
import { useEffect, useRef, useState } from 'react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import {
  Archive,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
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
import { RoseIcon } from '../../components/ui/RoseIcon';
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
import { UiElement, trackProps, trackUi } from '../../lib/analytics/analytics';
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
            <RoseIcon className={ICON_SECTION.section.rowIcon} />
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
  status: 'ACTIVE' | 'EXPIRING_SOON' | 'USED' | 'EXPIRED' | string;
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

/** The stack shows the last five invites (Identity's MEMBER_INVITE_HISTORY_COUNT). */
export const INVITE_STACK_MAX = 5;

const placesLeft = (inv: Pick<InviteSummary, 'maxUses' | 'usedCount'>) => Math.max(0, inv.maxUses - inv.usedCount);
const isOpen = (inv: Pick<InviteSummary, 'status'>) => inv.status === 'ACTIVE' || inv.status === 'EXPIRING_SOON';

/** "1 joined · 2 left · Expires in 3 days", "All 3 joined", "1 joined · 2 missed · Expired 4 Jan" (as iOS). */
export function inviteUsageLine(inv: InviteSummary, nowMs = Date.now(), locale?: string): string {
  if (inv.status === 'USED') return inv.maxUses === 1 ? 'Joined' : `All ${inv.maxUses} joined`;
  if (inv.status === 'EXPIRED') {
    const day = new Date(inv.expiresAt * 1000).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
    return `${inv.usedCount} joined · ${placesLeft(inv)} missed · Expired ${day}`;
  }
  return `${inv.usedCount} joined · ${placesLeft(inv)} left · ${inviteExpiryText(inv.expiresAt, nowMs)}`;
}

/** "Last 5 invites: 7 joined · 3 missed · 2 places open" (as iOS). */
export function inviteStackSummary(invites: InviteSummary[]): string {
  const joined = invites.reduce((n, inv) => n + inv.usedCount, 0);
  const missed = invites.filter((inv) => inv.status === 'EXPIRED').reduce((n, inv) => n + placesLeft(inv), 0);
  const open = invites.filter(isOpen).reduce((n, inv) => n + placesLeft(inv), 0);
  const parts = [`${joined} joined`, `${missed} missed`];
  if (open > 0) parts.push(open === 1 ? '1 place open' : `${open} places open`);
  return `${invites.length === 1 ? 'Your invite' : `Last ${invites.length} invites`}: ${parts.join(' · ')}`;
}

const INVITE_BADGE: Record<string, { cls: string; text: string }> = {
  USED: { cls: 'bg-green-500/15 text-green-700 dark:text-green-400', text: 'Used' },
  EXPIRING_SOON: { cls: 'bg-red-500/15 text-red-700 dark:text-red-400', text: 'Expiring soon' },
  EXPIRED: { cls: 'bg-gray-500/15 text-gray-600 dark:text-gray-400', text: 'Expired' },
  ACTIVE: { cls: 'bg-accent/10 text-accent', text: 'Active' },
};
const badgeOf = (status: string) => INVITE_BADGE[status] ?? INVITE_BADGE.ACTIVE;

/** The fanned stack (as iOS InviteStackView): each step back shows this far past the card in front. */
const STACK_PEEK_PX = 16;
/** Cards further than this from the front hide behind the last visible one. */
const STACK_VISIBLE_DEPTH = 3;
/** How much smaller each step back is. */
const STACK_SHRINK = 0.07;
/** The front card's width: room left for the cards peeking out at both sides. */
const STACK_CARD_WIDTH = `min(300px, max(200px, calc(100% - ${2 * STACK_VISIBLE_DEPTH * STACK_PEEK_PX}px)))`;

/**
 * Where a card `depth` steps from the front sits: smaller, its outer edge pushed out by the peek.
 * Newer cards (already looked at) stay to the left, older ones wait to the right.
 */
export function stackCardTransform(depth: number): { transform: string; hidden: boolean } {
  const steps = Math.min(Math.abs(depth), STACK_VISIBLE_DEPTH);
  const round = (n: number) => Math.round(n * 100) / 100;
  const scale = round(1 - steps * STACK_SHRINK);
  const side = Math.sign(depth);
  const x = side === 0 ? '-50%' : `calc(-50% + ${round(side * (1 - scale) * 50)}% + ${side * steps * STACK_PEEK_PX}px)`;
  return { transform: `translateX(${x}) scale(${scale})`, hidden: Math.abs(depth) > STACK_VISIBLE_DEPTH };
}

/** Pixels a pointer must travel sideways to count as a swipe through the stack. */
const SWIPE_PX = 40;

export function InviteFriendCard({ userId, inviterName = '' }: { userId: string; initialCode?: string; inviterName?: string }) {
  const { showToast } = useOptionalToast();
  const firstName = inviterName.trim().split(/\s+/)[0] ?? '';
  const [invites, setInvites] = useState<InviteSummary[] | null>(null);
  const [allowance, setAllowance] = useState<InviteAllowance | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  /** Whether the sharer's first name goes on the card, the message and the link. Checked each visit. */
  const [showName, setShowName] = useState(true);
  const [current, setCurrent] = useState(0);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  const load = async () => {
    try {
      const res = (await IdentityApi.listMyInvites()) as { invites?: InviteSummary[]; allowance?: InviteAllowance };
      setInvites((res.invites ?? []).slice(0, INVITE_STACK_MAX));
      setCurrent(0);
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
    inviterName: showName ? firstName : '',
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

  /** Moves through the stack: next = the older invite behind. Buttons report via trackProps, swipes here. */
  const browse = (next: boolean, count: number, fromSwipe = false) => {
    const to = current + (next ? 1 : -1);
    if (to < 0 || to >= count) return;
    if (fromSwipe) trackUi(UiElement.PROFILE_INVITE_STACK_BROWSE, { value: next ? 'next' : 'previous' });
    setCurrent(to);
  };

  const renderStack = (list: InviteSummary[]) => {
    const index = Math.min(current, list.length - 1);
    const inv = list[index];
    const badge = badgeOf(inv.status);
    const shareable = isOpen(inv);
    return (
      <div role="group" aria-roledescription="carousel" aria-label="Your last invites" className="space-y-3">
        <div
          className="relative touch-pan-y select-none"
          data-testid="invite-stack-surface"
          data-track-exempt="gesture: swiping the invite stack; reported as profile.invite_stack_browse in browse()"
          onPointerDown={(e) => {
            swipeStart.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerUp={(e) => {
            const start = swipeStart.current;
            swipeStart.current = null;
            if (!start) return;
            const dx = e.clientX - start.x;
            if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(e.clientY - start.y)) browse(dx < 0, list.length, true);
          }}
          onPointerCancel={() => {
            swipeStart.current = null;
          }}
        >
          {/* Holds the front card's height; the cards are laid over it. */}
          <div aria-hidden="true" className="mx-auto" style={{ width: STACK_CARD_WIDTH, aspectRatio: '4 / 5' }} />
          {list.map((card, i) => {
            const depth = i - index;
            const { transform, hidden } = stackCardTransform(depth);
            const style = {
              width: STACK_CARD_WIDTH,
              transform,
              opacity: hidden ? 0 : 1,
              zIndex: 10 - Math.abs(depth),
              transition: 'transform 380ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 200ms',
            };
            const face = (
              <InvitationCard
                content={contentFor(card)}
                width={300}
                className={`w-full h-auto rounded-2xl ${card.status === 'EXPIRED' ? 'grayscale' : ''}`}
              />
            );
            return depth === 0 ? (
              <div
                key={card.inviteCode}
                role="group"
                aria-roledescription="slide"
                aria-label={`Invite ${index + 1} of ${list.length}`}
                className="absolute top-0 left-1/2 rounded-2xl shadow-xl"
                style={style}
              >
                {face}
              </div>
            ) : (
              <div
                key={card.inviteCode}
                aria-hidden="true"
                onClick={() => browse(depth > 0, list.length)}
                {...trackProps(UiElement.PROFILE_INVITE_STACK_BROWSE, { value: depth > 0 ? 'next' : 'previous' })}
                className="absolute top-0 left-1/2 rounded-2xl shadow-lg cursor-pointer"
                style={style}
              >
                {face}
              </div>
            );
          })}
        </div>
        {list.length > 1 ? (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-label="Newer invite"
              disabled={index === 0}
              onClick={() => browse(false, list.length)}
              {...trackProps(UiElement.PROFILE_INVITE_STACK_BROWSE, { value: 'previous' })}
              className="p-1.5 rounded-lg border border-border hover:bg-surface-hover disabled:opacity-30 cursor-pointer disabled:cursor-default"
            >
              <ChevronLeft className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
            </button>
            <p className="text-[11px] font-semibold text-text-secondary" aria-live="polite">
              {index + 1} of {list.length} · swipe for {index + 1 < list.length ? 'older' : 'newer'}
            </p>
            <button
              type="button"
              aria-label="Older invite"
              disabled={index + 1 >= list.length}
              onClick={() => browse(true, list.length)}
              {...trackProps(UiElement.PROFILE_INVITE_STACK_BROWSE, { value: 'next' })}
              className="p-1.5 rounded-lg border border-border hover:bg-surface-hover disabled:opacity-30 cursor-pointer disabled:cursor-default"
            >
              <ChevronRight className={ICON_SECTION.section.actionIcon} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <p className="text-[11px] text-text-secondary text-center">This is the card your friend receives when you share.</p>

        {/* The front invite's details stay off the card. */}
        <div className="flex flex-col items-center gap-2" data-testid="invite-details" data-invite-status={inv.status}>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full ${badge.cls}`} data-testid="invite-badge">
              {badge.text}
            </span>
            <span className={`text-xs font-medium ${inv.status === 'EXPIRING_SOON' ? 'text-red-600 dark:text-red-400' : 'text-text-secondary'}`}>
              {inviteUsageLine(inv)}
            </span>
          </div>
          {shareable ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => void copy(inv.inviteCode)}
                {...trackProps(UiElement.PROFILE_INVITE_CODE_COPY)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-border bg-surface hover:bg-surface-hover text-xs font-semibold cursor-pointer"
              >
                <Copy className={ICON_SECTION.section.actionIcon} aria-hidden="true" /> Copy code
              </button>
              <button
                type="button"
                onClick={() => void share(inv)}
                {...trackProps(UiElement.PROFILE_INVITE_CODE_SHARE)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 cursor-pointer"
              >
                <Share2 className={ICON_SECTION.section.actionIcon} aria-hidden="true" /> Share invite
              </button>
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div
      role="region"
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

      <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer select-none w-fit">
        <input
          type="checkbox"
          checked={showName}
          onChange={(e) => setShowName(e.target.checked)}
          {...trackProps(UiElement.PROFILE_INVITE_SHOW_NAME, { value: showName ? 'off' : 'on' })}
          className="w-4 h-4 accent-accent shrink-0 cursor-pointer"
        />
        Show my name on the invite
      </label>

      {invites && invites.length > 0 ? (
        <div className="space-y-2">
          <h4 className="text-[10px] uppercase tracking-[0.25em] font-black text-text-secondary">Your last invites</h4>
          <p className="text-xs text-text-secondary" data-testid="invites-summary">
            {inviteStackSummary(invites)}
          </p>
          {renderStack(invites)}
        </div>
      ) : invites ? (
        <p className="text-xs text-text-secondary">
          You haven&rsquo;t created an invite yet. Your last five invites, and how many people joined with each, appear here.
        </p>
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
    </div>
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
  activating,
  proSummary,
  showPersonalization,
}: {
  userId: string;
  onOpenChat?: () => void;
  activating?: boolean;
  proSummary?: string;
  showPersonalization?: boolean;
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
                {isPro ? (proSummary ?? 'Mr OneHook Pro active') : 'Free plan'}
              </h3>
              <p className="text-xs text-text-secondary">
                {isPro
                  ? 'Unlimited messages · 3 saved chats · Photos, PDFs & voice context'
                  : '10 messages per day · 1 saved chat. Mr OneHook Pro adds unlimited messages, 3 saved chats and files.'}
              </p>
              {activating && (
                <p role="status" className="text-xs text-text-secondary">Activating your membership…</p>
              )}
            </div>
            <div className="flex items-center gap-2">
              {onOpenChat && (
                <button
                  type="button"
                  onClick={onOpenChat}
                  // TODO(telemetry-parity): switch to UiElement.PROFILE_MR_ONEHOOK_CHAT_OPEN once enabled on web.
                  data-track-exempt="disabled: pending telemetry web parity enablement for profile.mr_onehook_chat_open"
                  className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 cursor-pointer"
                >
                  <MessageCircle className={ICON_SECTION.section.actionIcon} /> Open chat
                </button>
              )}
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
              {isPro ? 'Manage Mr OneHook Pro' : 'Get Mr OneHook Pro'}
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

        {showPersonalization && (
          <div className="bg-surface-card border border-border rounded-2xl p-6 space-y-2 text-text">
            <h3 className="text-sm font-semibold text-text">Personalization</h3>
            <p className="text-xs text-text-secondary leading-relaxed">
              OneHook AI uses your in-app activity to personalize your matches. This follows your
              app privacy choices — manage analytics consent to control how your activity is used.
            </p>
          </div>
        )}
      </div>

      <ModalDialog open={tourOpen} onClose={() => setTourOpen(false)} label="How Mr.OneHook works" className="max-w-md">
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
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
