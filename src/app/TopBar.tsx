import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { BrandWordmark } from '../components/common/BrandWordmark';
import { themeOptions } from '../components/profile/theme-options';
import { useTheme } from '../lib/theme';
import { UiElement, trackProps } from '../lib/analytics/analytics';
import type { AppTab } from '../lib/app-mode';
import { ICON_SECTION } from '../lib/icon-tokens';

interface TopBarProps {
  activeTab: AppTab;
  onNavigateToDiscovery: () => void;
  paidTierName?: string;
}

export function TopBar({ activeTab, onNavigateToDiscovery, paidTierName }: TopBarProps) {
  const { resolvedTheme } = useTheme();
  // Each view mounts its controls into the shared header slot.
  const chat = activeTab === 'MATCHES';
  const settings = activeTab === 'SETTINGS';
  const profile = activeTab === 'PROFILE';
  const discover = activeTab === 'DISCOVERY';
  // Reserve the controls' intrinsic width first. The badge gives way before the name.
  const compactBrand = chat ? '@max-[39rem]/shell:hidden short-rail:hidden'
    : discover ? '@max-[5.125rem]/brand:hidden' : '';
  const slotLayout = discover || activeTab === 'LIKES'
    ? 'flex flex-1 min-w-max items-center justify-end'
    : settings
      ? 'order-last @min-[30rem]:order-first @min-[30rem]:flex-1'
      : chat
        ? 'flex min-w-0 flex-1 items-center justify-center @min-[66rem]/shell:flex-none short-rail:flex-none short-rail:max-w-[43%]'
        : profile
          ? '@container/preview flex min-w-11 flex-1 items-center justify-end'
          : 'relative flex-1 min-w-0 flex items-center justify-center lg:flex-none lg:absolute lg:left-[calc(50%+2.75rem)] lg:-translate-x-1/2 lg:max-w-[55%]';
  return (
    <header className="@container/shell relative z-40 bg-surface-card border-b border-border shrink-0 select-none">
      <div
        className={`relative flex items-center justify-between sm:px-6 short-rail:px-3 ${
          chat ? 'flex-wrap gap-x-1 px-2 sm:gap-x-3 short-rail:gap-x-1'
            : discover ? 'gap-x-0 px-2 @min-[26rem]/shell:gap-x-1' : 'gap-x-2 px-3'
        } ${profile ? '@max-[23rem]/shell:gap-x-1 @max-[23rem]/shell:px-2' : ''}`}
      >
        <button
          type="button"
          className={`flex h-14 min-w-[32px] items-center gap-2 cursor-pointer hover:opacity-80 transition-opacity ${
            discover ? '@container/brand w-44 sm:w-52 justify-start' : 'justify-center'
          }`}
          onClick={onNavigateToDiscovery}
          title="OneHook Home"
          aria-label="OneHook Home"
          {...trackProps(UiElement.NAV_HOME_LOGO)}
        >
          <BrandWordmark
            appearance={resolvedTheme}
            className={`text-lg sm:text-2xl font-bold tracking-tight text-text ${discover ? '@max-[6.875rem]/brand:text-sm @max-[6.875rem]/brand:gap-1' : ''}`}
            textClassName={compactBrand}
            text="OneHook"
          />
          {paidTierName && (
            <span
              className={`${discover ? '@max-[11rem]/brand:hidden' : settings ? '@max-[24rem]/shell:hidden' : '@max-[19rem]/shell:hidden'} text-[9px] px-1.5 py-1 bg-accent text-bg rounded-full tracking-widest font-bold leading-none uppercase ${compactBrand}`}
            >
              {paidTierName}
            </span>
          )}
        </button>
        <div
          className={
            settings
              ? '@container relative flex min-w-0 flex-1 self-stretch items-center justify-end gap-1'
              : 'contents'
          }
        >
          <div id="topbar-center-slot" className={slotLayout} />
          {chat && (
            <div
              id="topbar-chat-tools"
              className="order-last basis-full empty:hidden min-w-0 @min-[66rem]/shell:order-none @min-[66rem]/shell:basis-auto @min-[66rem]/shell:flex-1 short-rail:order-none short-rail:basis-auto short-rail:flex-1"
            />
          )}
          <AppearanceMenu alignToHeader={settings} />
        </div>
      </div>
    </header>
  );
}

function AppearanceMenu({ alignToHeader }: { alignToHeader: boolean }) {
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = themeOptions.find((option) => option.value === theme)!;
  const TriggerIcon = selected.icon;

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    container.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      className={alignToHeader ? 'shrink-0' : 'relative shrink-0'}
      ref={container}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(!open)}
        aria-label="Change appearance"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Appearance: ${selected.label}`}
        {...trackProps(UiElement.SETTINGS_THEME_OPEN)}
        className={`${ICON_SECTION.header.button} min-w-11 min-h-11`}
      >
        <TriggerIcon className={ICON_SECTION.header.icon} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Appearance"
          className="absolute right-0 top-full mt-1 w-56 bg-surface-card border border-border rounded-2xl shadow-xl p-1.5 z-50"
          onKeyDown={(event) => {
            if (event.key === 'Escape') return close();
            const items: HTMLButtonElement[] = Array.from(
              event.currentTarget.querySelectorAll('button')
            );
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const keys: Record<string, number> = {
              ArrowDown: (index + 1) % items.length,
              ArrowUp: (index + items.length - 1) % items.length,
              Home: 0,
              End: items.length - 1,
            };
            if (event.key in keys) {
              event.preventDefault();
              items[keys[event.key]].focus();
            }
          }}
          data-track-exempt="gesture: keyboard navigation within appearance options"
        >
          {themeOptions.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={theme === value}
              onClick={() => {
                setTheme(value);
                close();
              }}
              {...trackProps(UiElement.SETTINGS_THEME_SELECT, { value })}
              className="w-full flex items-center gap-3 px-3 min-h-11 rounded-xl text-left text-sm hover:bg-surface-hover aria-checked:bg-surface-hover aria-checked:font-semibold cursor-pointer"
            >
              <Icon className={ICON_SECTION.header.menuItem} />
              {value === 'system' ? 'Use device settings' : label}
              {theme === value && <Check className={`${ICON_SECTION.header.menuItem} ml-auto`} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
