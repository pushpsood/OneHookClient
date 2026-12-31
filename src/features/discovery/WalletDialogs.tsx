/**
 * Boost and wallet dialogs shared by Discover and Profile.
 */
import { useEffect, useState } from 'react';
import { Archive, Flame, X, Zap } from 'lucide-react';
import { RoseIcon } from '../../components/ui/RoseIcon';
import { ModalDialog } from '../../components/common/ModalDialog';
import { LoadingSpinner } from '../../components/common/LoadingSpinner';
import { useToast } from '../../components/common/Toast';
import { MatchingApi } from '../../api/matching';
import type { RoseQuota } from '../../api/rest';
import {
  isWalletBoosting,
  refreshArchives,
  refreshWallet,
  startBoostFromWallet,
  useArchiveStore,
  useWalletStore,
} from '../../store/archive-store';
import { useAppStore } from '../../store/app-store';
import { isMatchingOn } from '../../lib/app-mode';
import { WalletProductKind } from '../../types';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { errorMessage } from '../../lib/api-errors';

export function formatCountdown(endsAtSec: number, nowMs: number): string {
  const remainingSec = Math.max(0, Math.floor((endsAtSec * 1000 - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function BoostDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { showToast } = useToast();
  const wallet = useWalletStore((s) => s.wallet);
  const loading = useWalletStore((s) => s.loading);
  const boosting = useWalletStore((s) => s.boosting);
  const [count, setCount] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (open) {
      void refreshWallet();
      setCount(1);
    }
  }, [open]);

  const activeBoost = isWalletBoosting(wallet, nowMs) ? wallet?.boost : undefined;

  useEffect(() => {
    if (!open || !activeBoost) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, activeBoost]);

  const available = wallet?.boosts ?? 0;
  const maxStack = Math.min(8, Math.max(1, available));
  const boostProducts = (wallet?.products ?? []).filter((p) => p.kind === WalletProductKind.BOOST);

  const handleStart = async () => {
    try {
      await startBoostFromWallet(count);
      showToast('Boost activated! Your profile reach is amplified.', 'success');
    } catch (err) {
      showToast(errorMessage(err, 'Could not start boost.'), 'error');
    }
  };

  return (
    <ModalDialog open={open} onClose={onClose} labelledBy="boost-dialog-title" className="max-w-md">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between shrink-0">
        <h2 id="boost-dialog-title" className="text-base font-serif italic font-bold text-text flex items-center gap-2 min-w-0">
          <Zap className={`${ICON_SECTION.modalHeader.icon} text-accent shrink-0`} aria-hidden="true" />{' '}
          <span className="truncate">Boost your visibility</span>
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close boost dialog"
          {...trackProps(UiElement.SHARED_ALERT_DISMISS, { action: 'dismiss' })}
          className={ICON_SECTION.modalHeader.button}
        >
          <X className={ICON_SECTION.modalHeader.icon} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
        {loading && !wallet ? (
          <div className="py-8 flex justify-center">
            <LoadingSpinner size="md" />
          </div>
        ) : (
          <>
            {activeBoost && (
              <div className="p-4 rounded-2xl bg-accent/10 border border-accent/30 space-y-1 text-center">
                <p className="text-[11px] uppercase tracking-widest font-bold text-accent flex items-center justify-center gap-1.5">
                  <Flame className={ICON_SECTION.section.actionIcon} /> Boosting live
                </p>
                <p className="text-2xl font-bold text-text tabular-nums">
                  {formatCountdown(activeBoost.endsAt, nowMs)}
                </p>
                <p className="text-xs text-text-secondary">
                  {activeBoost.multiplier.toFixed(1)}x reach ({activeBoost.count} boost{activeBoost.count === 1 ? '' : 's'} active)
                </p>
              </div>
            )}

            <div className="p-4 rounded-2xl border border-border bg-surface space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-text-secondary">Available boosts</span>
                <span className="text-sm font-bold text-text">{available}</span>
              </div>
              <p className="text-xs text-text-secondary leading-relaxed">
                Each boost puts your profile higher in discovery for 30 minutes. Stack multiple boosts to extend duration and increase your reach multiplier.
              </p>

              {available > 0 ? (
                <div className="space-y-3 pt-1">
                  {available > 1 && (
                    <div className="space-y-1.5">
                      <span className="text-[11px] font-semibold text-text-secondary block">
                        Boosts to use ({count} · {count * 30} min)
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {Array.from({ length: maxStack }, (_, i) => i + 1).map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setCount(n)}
                            aria-pressed={count === n}
                            // TODO(telemetry-parity): switch to UiElement.DISCOVER_BOOST_START once enabled on web.
                            data-track-exempt="disabled: pending telemetry web parity enablement for discover.boost_start"
                            className={`px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                              count === n
                                ? 'bg-accent text-bg border-accent'
                                : 'bg-bg border-border text-text'
                            }`}
                          >
                            {n}x
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={boosting}
                    onClick={() => void handleStart()}
                    // TODO(telemetry-parity): switch to UiElement.DISCOVER_BOOST_START once enabled on web.
                    data-track-exempt="disabled: pending telemetry web parity enablement for discover.boost_start"
                    className="w-full py-3 rounded-xl bg-accent text-bg text-xs font-semibold hover:opacity-90 disabled:opacity-40 cursor-pointer"
                  >
                    {boosting
                      ? 'Starting boost…'
                      : activeBoost
                        ? `Extend boost (+${count})`
                        : `Start ${count} boost${count === 1 ? '' : 's'} now`}
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5 pt-1">
                  {boostProducts.length > 0 && (
                    <div className="grid grid-cols-1 min-[360px]:grid-cols-3 gap-2">
                      {boostProducts.map((p) => (
                        <div key={p.productId} className="p-2.5 rounded-xl border border-border bg-bg text-center">
                          <p className="text-sm font-bold text-text">{p.quantity}</p>
                          <p className="text-[10px] text-text-secondary">boost{p.quantity === 1 ? '' : 's'}</p>
                          <p className="text-xs font-semibold text-accent mt-1">{p.displayPrice}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-text-muted leading-relaxed">
                    Boost packs are purchased through the OneHook iOS/Android app and sync directly to your account balance.
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </ModalDialog>
  );
}

const walletSections = [
  { id: 'boosts', label: 'Boosts', kind: WalletProductKind.BOOST, Icon: Zap },
  { id: 'roses', label: 'Roses', kind: WalletProductKind.ROSE, Icon: RoseIcon },
  { id: 'archives', label: 'Archives', kind: WalletProductKind.ARCHIVE, Icon: Archive },
] as const;
type WalletSection = typeof walletSections[number]['id'];

const balanceTones = {
  roses: 'from-[#321822] via-[#572735] to-[#9c5157] text-[#ffd8c8]',
  boosts: 'from-[#261a13] via-[#52331a] to-[#92541d] text-[#ffda85]',
  archives: 'from-[#141e33] via-[#253854] to-[#495f83] text-[#c1d9ff]',
};

function WalletBalance({ section, label, total }: {
  section: WalletSection;
  label: string;
  total: number | undefined;
}) {
  return (
    <div className={`relative isolate flex items-center justify-between gap-3 overflow-hidden rounded-2xl bg-linear-to-br px-5 py-4 @max-[19rem]/wallet:px-4 ${balanceTones[section]}`}>
      <div className="min-w-0 text-white">
        <h3 className="text-sm font-medium">{label}</h3>
        <p className="mt-1 text-[2.625rem] font-semibold leading-[1.1] tracking-tight tabular-nums [overflow-wrap:anywhere]">
          {total?.toLocaleString() ?? '—'}
        </p>
      </div>
      <div aria-hidden="true" className="relative mr-1 grid size-16 shrink-0 place-items-center @max-[19rem]/wallet:size-12">
        <svg viewBox="-116 -90 232 180" fill="none" className="absolute -z-10 w-[232px] max-w-none [mask-image:linear-gradient(to_right,transparent,black_40%)]">
          {Array.from({ length: 9 }, (_, i) => (
            <ellipse key={i} rx={46 + i * 8} ry={39 + i * 2} transform={`rotate(${i * 6 - 58})`}
              stroke="currentColor" strokeWidth=".75" opacity=".25" />
          ))}
        </svg>
        {section === 'roses' ? <RoseIcon className="size-full drop-shadow-lg" /> : section === 'boosts'
          ? <Zap className="size-4/5 fill-current stroke-[1.5]" />
          : <Archive className="size-3/4 stroke-[1.5]" />}
      </div>
    </div>
  );
}

function BalanceRow({ label, detail, value, limit }: {
  label: string;
  detail?: string;
  value: number;
  limit?: number;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-3.5 last:pb-0">
      <dt className="text-sm font-semibold">
        {label}
        {detail && <span className="mt-0.5 block text-[13px] font-normal text-text-secondary">{detail}</span>}
      </dt>
      <dd className="text-lg font-semibold tabular-nums [overflow-wrap:anywhere]">
        {value.toLocaleString()}
        {limit != null && <span className="text-sm font-normal text-text-secondary"> of {limit.toLocaleString()}</span>}
      </dd>
    </div>
  );
}

export function WalletSheet({
  open,
  onClose,
  initialSection = 'boosts',
  onRoseQuota,
}: {
  open: boolean;
  onClose: () => void;
  initialSection?: WalletSection;
  onRoseQuota?: (quota: RoseQuota) => void;
}) {
  const [section, setSection] = useState<WalletSection>(initialSection);
  const wallet = useWalletStore((s) => s.wallet);
  const loading = useWalletStore((s) => s.loading);
  const archiveAllowance = useArchiveStore((s) => s.list?.allowance);
  const matching = useAppStore(s => isMatchingOn(s.userState));
  const [roseQuota, setRoseQuota] = useState<RoseQuota | null>(null);
  const [boostOpen, setBoostOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [quotaFailed, setQuotaFailed] = useState(false);

  useEffect(() => {
    if (open) setSection(initialSection);
    else setBoostOpen(false);
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void refreshWallet();
    setRoseQuota(null);
    setQuotaFailed(false);
    if (matching) {
      void MatchingApi.rosesRemaining()
        .then((quota) => {
          if (!active) return;
          setRoseQuota(quota);
          onRoseQuota?.(quota);
        })
        .catch(() => { if (active) setQuotaFailed(true); });
    }
    return () => { active = false; };
  }, [open, matching, onRoseQuota, retry]);

  useEffect(() => {
    if (open && matching && section === 'archives' && !archiveAllowance) void refreshArchives();
  }, [open, matching, section, archiveAllowance]);

  const current = walletSections.find(tab => tab.id === section)!;
  const products = (wallet?.products ?? []).filter(p => p.kind === current.kind);
  const archives = matching ? archiveAllowance : undefined;
  const roseTotal = wallet && (!matching || roseQuota) ? wallet.roses + (roseQuota?.remaining ?? 0) : undefined;
  const archiveTotal = archives ? archives.includedLeft + archives.purchased : matching ? undefined : wallet?.archives;

  return (
    <>
      <ModalDialog open={open} onClose={onClose} labelledBy="wallet-dialog-title" className="max-w-md @container/wallet">
        <div className="flex shrink-0 items-center justify-between gap-2 pl-5 pr-3 pt-3 pb-1">
          <h2 id="wallet-dialog-title" className="text-xl font-semibold tracking-tight">Wallet &amp; Credits</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close wallet"
            {...trackProps(UiElement.SHARED_ALERT_DISMISS, { action: 'dismiss' })}
            className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-text-secondary hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-text-secondary"
          >
            <span className="grid size-8 place-items-center rounded-full bg-surface-hover">
              <X className={ICON_SECTION.modalHeader.icon} aria-hidden />
            </span>
          </button>
        </div>

        <div role="tablist" aria-label="Wallet credits" className="mx-4 grid shrink-0 grid-cols-3 border-b border-border @min-[21rem]/wallet:mx-5">
          {walletSections.map(({ id, label, Icon }, index) => (
            <button
              key={id}
              id={`wallet-tab-${id}`}
              type="button"
              role="tab"
              aria-controls="wallet-panel"
              aria-selected={section === id}
              tabIndex={section === id ? 0 : -1}
              onClick={() => setSection(id)}
              onKeyDown={event => {
                const n = walletSections.length;
                const to = { ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n, Home: 0, End: n - 1 }[event.key];
                if (to == null) return;
                event.preventDefault();
                setSection(walletSections[to].id);
                event.currentTarget.parentElement?.querySelectorAll('button')[to]?.focus();
              }}
              data-track-exempt="disabled: pending telemetry web parity enablement for paywall.wallet_open"
              className="flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1.5 border-b-2 border-transparent text-[13px] font-semibold text-text-secondary hover:text-text aria-selected:border-text aria-selected:text-text @min-[22rem]/wallet:text-sm"
            >
              <Icon className={`${ICON_SECTION.toolbar.pillIcon} @max-[20rem]/wallet:hidden`} aria-hidden />
              {label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id="wallet-panel" aria-labelledby={`wallet-tab-${section}`} tabIndex={0} key={section}
          className="min-h-0 overflow-y-auto overscroll-contain p-4 @min-[21rem]/wallet:p-5">
          {!wallet ? (
            <div className="flex min-h-36 flex-col items-center justify-center gap-2 text-sm">
              {loading ? <LoadingSpinner size="md" /> : (
                <>
                  <p role="alert">Couldn’t load your wallet.</p>
                  <button type="button" onClick={() => setRetry(r => r + 1)}
                    data-track-exempt="disabled: pending telemetry web parity enablement for paywall.wallet_open"
                    className="min-h-11 cursor-pointer font-semibold underline">Try again</button>
                </>
              )}
            </div>
          ) : (
            <>
              {section === 'roses' && (
                <>
                  <WalletBalance section={section} label={matching ? 'Available roses' : 'Purchased roses'}
                    total={roseTotal} />
                  {matching ? (
                    <dl className="mt-1 divide-y divide-border px-1">
                      {roseQuota ? (
                        <BalanceRow label="Daily roses" detail="Used first" value={roseQuota.remaining} limit={roseQuota.limit} />
                      ) : (
                        <div className="flex items-center justify-between gap-2 py-3 text-sm">
                          <dt>Daily roses</dt>
                          <dd>{quotaFailed ? (
                            <button type="button" onClick={() => setRetry(r => r + 1)}
                              data-track-exempt="disabled: pending telemetry web parity enablement for paywall.wallet_open"
                              className="min-h-11 cursor-pointer font-semibold underline">Try again</button>
                          ) : 'Loading…'}</dd>
                        </div>
                      )}
                      <BalanceRow label="Purchased roses" detail="Never expire" value={wallet.roses} />
                    </dl>
                  ) : <p className="mt-4 text-sm text-text-secondary">Purchased roses never expire.</p>}
                </>
              )}

              {section === 'boosts' && (
                <>
                  <WalletBalance section={section} label="Available boosts" total={wallet.boosts} />
                  <p className="my-4 text-sm leading-relaxed text-text-secondary">Each boost moves your profile higher in Discover for 30 minutes.</p>
                  {wallet.boosts > 0 && (
                    <button
                      type="button"
                      onClick={() => setBoostOpen(true)}
                      data-track-exempt="disabled: pending telemetry web parity enablement for discover.boost_open"
                      className="w-full min-h-11 rounded-xl bg-accent text-bg text-sm font-semibold cursor-pointer"
                    >
                      Activate boost
                    </button>
                  )}
                </>
              )}

              {section === 'archives' && (
                <>
                  <WalletBalance section={section} label={matching ? 'Available archive slots' : 'Purchased credits'}
                    total={archiveTotal} />
                  {matching && (
                    <dl className="mt-1 divide-y divide-border px-1">
                      {archives && <BalanceRow label="Included with your plan" value={archives.includedLeft} limit={archives.includedPerRefill || undefined} />}
                      <BalanceRow label="Purchased credits" value={archives?.purchased ?? wallet.archives} />
                    </dl>
                  )}
                </>
              )}

              {products.length > 0 && (
                <div className="mt-5 space-y-2.5 border-t border-border pt-4">
                  <h3 className="text-sm font-semibold">Available packs</h3>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(5.5rem,100%),1fr))] gap-2">
                    {products.map(p => (
                      <div key={p.productId} className="rounded-xl bg-surface-hover px-2 py-3 text-center [overflow-wrap:anywhere]">
                        <p className="text-base font-semibold tabular-nums">{p.quantity}</p>
                        <p className="mt-0.5 text-xs text-text-secondary">{p.displayPrice}</p>
                      </div>
                    ))}
                  </div>
                  <p className="text-[13px] leading-relaxed text-text-secondary">
                    Buy packs in the OneHook mobile app and use them here too.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </ModalDialog>
      <BoostDialog open={boostOpen} onClose={() => setBoostOpen(false)} />
    </>
  );
}
