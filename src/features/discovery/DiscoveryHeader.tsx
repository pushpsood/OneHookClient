import { useEffect, useState } from 'react';
import { SlidersHorizontal, Zap } from 'lucide-react';
import { HeaderSlot } from '../../app/HeaderSlot';
import { RoseIcon } from '../../components/ui/RoseIcon';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { isWalletBoosting, useWalletStore } from '../../store/archive-store';
import { formatCountdown } from './WalletDialogs';

const action = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl text-sm font-semibold tabular-nums transition-colors cursor-pointer hover:bg-surface-hover @min-[38rem]/shell:gap-2 @min-[38rem]/shell:px-3';
const label = 'hidden @min-[38rem]/shell:inline';
const credit = action + ' px-1 @max-[22rem]/shell:flex-col @max-[22rem]/shell:gap-0 @max-[22rem]/shell:text-xs';

export function BoostHeaderPill({ onOpen }: { onOpen: () => void }) {
  const wallet = useWalletStore((s) => s.wallet);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const boost = isWalletBoosting(wallet, nowMs) ? wallet?.boost : undefined;
  useEffect(() => {
    if (!boost) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [boost]);

  const remaining = wallet?.boosts ?? '—';
  const timer = boost && `${boost.multiplier.toFixed(1)}× · ${formatCountdown(boost.endsAt, nowMs)}`;
  const name = `Boost (${remaining})${timer ? ' · ' + timer : ''}`;
  return (
    <button type="button" onClick={onOpen} title={name} aria-label={name} aria-haspopup="dialog"
      data-track-exempt="disabled: pending telemetry web parity enablement for discover.boost_open"
      className={`${credit} ${boost ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200' : ''}`}>
      <Zap className={`${ICON_SECTION.header.icon} text-amber-600 dark:text-amber-400 fill-current`} aria-hidden />
      <span className={label}>Boosts</span>
      <span>{remaining}</span>
      {timer && <span className="hidden @min-[49rem]/shell:inline text-xs">{timer}</span>}
    </button>
  );
}

type DiscoveryHeaderProps = { onUpgrade: () => void } | {
  roses: number | null;
  onRoses: () => void;
  onBoost: () => void;
  onPreferences: () => void;
};

export function DiscoveryHeader(props: DiscoveryHeaderProps) {
  const locked = 'onUpgrade' in props;
  const name = locked ? 'Roses' : `Roses (${props.roses ?? '—'})`;
  return (
    <>
      <h1 className="sr-only">Discover</h1>
      <HeaderSlot id="topbar-center-slot">
        <div role="group" aria-label="Discovery controls" className="flex items-center @min-[26rem]/shell:gap-1">
          <button type="button" aria-label={name} title={name} aria-haspopup="dialog"
            onClick={locked ? props.onUpgrade : props.onRoses}
            data-track-exempt={locked ? undefined : 'disabled: pending telemetry web parity enablement for paywall.wallet_open'}
            {...(locked && trackProps(UiElement.DISCOVER_UPGRADE_OPEN))}
            className={credit}>
            <RoseIcon className={ICON_SECTION.header.icon} />
            <span className={label}>Roses</span>
            {!locked && <span>{props.roses ?? '—'}</span>}
          </button>
          {locked ? (
            <button type="button" onClick={props.onUpgrade} aria-label="Boost profile" title="Boost profile"
              {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)} className={action}>
              <Zap className={`${ICON_SECTION.header.icon} text-amber-600 dark:text-amber-400 fill-current`} aria-hidden />
              <span className={label}>Boosts</span>
            </button>
          ) : <BoostHeaderPill onOpen={props.onBoost} />}
          <button type="button" onClick={locked ? props.onUpgrade : props.onPreferences}
            aria-label="Discovery preferences" title="Discovery preferences" aria-haspopup="dialog"
            data-track-exempt={locked ? undefined : 'disabled: pending telemetry web parity enablement for discover.preferences_open'}
            {...(locked && trackProps(UiElement.DISCOVER_UPGRADE_OPEN))}
            className={action}>
            <SlidersHorizontal className={ICON_SECTION.header.icon} aria-hidden />
            <span className="hidden @min-[48rem]/shell:inline">Preferences</span>
          </button>
        </div>
      </HeaderSlot>
    </>
  );
}
