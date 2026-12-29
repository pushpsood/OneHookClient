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
  // The chat picker and safety controls are portalled in after this header mounts.
  const chat = activeTab === 'MATCHES';
  return (
    <header className="relative z-40 bg-surface-card border-b border-border shrink-0 select-none">
      <div className="relative flex flex-wrap md:flex-nowrap items-center justify-between gap-x-2 px-3 sm:px-6">
        <button
          type="button"
          className="flex h-14 items-center gap-2 cursor-pointer hover:opacity-80 transition-opacity"
          onClick={onNavigateToDiscovery}
          title="OneHook Home"
          aria-label="OneHook Home"
          {...trackProps(UiElement.NAV_HOME_LOGO)}
        >
          <BrandWordmark
            appearance={resolvedTheme}
            className="text-lg sm:text-2xl font-bold tracking-tight text-text"
            text="OneHook"
          />
          {paidTierName && (
            <span className="text-[9px] px-1.5 py-1 bg-accent text-bg rounded-full tracking-widest font-bold leading-none uppercase">
              {paidTierName}
            </span>
          )}
        </button>
        <div
          id="topbar-center-slot"
          className={`relative flex-1 min-w-0 flex items-center justify-center lg:flex-none lg:absolute lg:left-[calc(50%+2.75rem)] lg:-translate-x-1/2 lg:max-w-[55%] ${
            chat ? 'max-md:order-last max-md:basis-full max-md:pb-2 max-md:empty:hidden' : ''
          }`}
        />
        <AppearanceMenu />
      </div>
    </header>
  );
}

function AppearanceMenu() {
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
      className="relative"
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
