import { NavigationItems, type NavigationProps } from './NavigationItems';

export function BottomTabBar(props: NavigationProps) {
  return (
    <nav
      aria-label="Mobile Navigation"
      className="md:hidden sticky bottom-0 z-50 bg-surface-card border-t border-border flex items-center shrink-0 select-none"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      data-call-widget-floor=""
    >
      <NavigationItems {...props} />
    </nav>
  );
}
