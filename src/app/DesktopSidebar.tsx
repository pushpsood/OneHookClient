import { LogOut } from 'lucide-react';
import { UiElement, trackProps } from '../lib/analytics/analytics';
import { ICON_SECTION } from '../lib/icon-tokens';
import { NavigationItems, type NavigationProps } from './NavigationItems';

export function DesktopSidebar({ onLogout, ...props }: NavigationProps & { onLogout: () => void }) {
  return (
    <aside className="hidden md:flex w-22 shrink-0 flex-col overflow-y-auto no-scrollbar border-r border-border bg-surface-card p-2 short-rail:w-16 short-rail:p-0 select-none">
      <nav aria-label="Main Navigation" className="flex shrink-0 flex-col gap-1 short-rail:gap-0 my-auto">
        <NavigationItems {...props} />
      </nav>
      <button
        type="button"
        title="Log out"
        onClick={onLogout}
        {...trackProps(UiElement.NAV_MENU_OPEN)}
        className="flex shrink-0 flex-col items-center gap-1 py-3 short-rail:h-[clamp(2.25rem,calc((100dvh-7rem)/6),2.75rem)] short-rail:py-0 justify-center rounded-xl text-[11px] font-medium text-text-secondary hover:bg-surface-hover hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
      >
        <LogOut
          aria-hidden="true"
          className={ICON_SECTION.nav.icon}
          strokeWidth={ICON_SECTION.nav.inactiveStrokeWidth}
        />
        <span className="short-rail:sr-only">Log out</span>
      </button>
    </aside>
  );
}
