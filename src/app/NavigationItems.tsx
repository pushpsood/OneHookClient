import { Compass, Heart, MessageCircle, Settings, User } from 'lucide-react';
import { MediaImage } from '../components/common/MediaImage';
import { APP_TAB_SCREEN, trackProps, UiElement } from '../lib/analytics/analytics';
import type { AppTab } from '../lib/app-mode';
import { ICON_SECTION } from '../lib/icon-tokens';

export interface NavigationProps {
  activeTab: AppTab;
  tabs: readonly AppTab[];
  onTabChange: (tab: AppTab) => void;
  likesCount?: number;
  requestCount?: number;
  unreadCount?: number;
  userPhoto?: string;
}

const discover = { label: 'Discover', Icon: Compass };
const destinations = {
  DISCOVERY: discover,
  MATCHING_INTRO: discover,
  MATCHES: { label: 'Messages', Icon: MessageCircle },
  LIKES: { label: 'Likes', Icon: Heart },
  PROFILE: { label: 'Profile', Icon: User },
  SETTINGS: { label: 'Settings', Icon: Settings },
};

export function NavigationItems({
  activeTab,
  tabs,
  onTabChange,
  userPhoto,
  likesCount = 0,
  requestCount = 0,
  unreadCount = 0,
}: NavigationProps) {
  const likesDescription = [
    likesCount && `${likesCount} pending ${likesCount === 1 ? 'like' : 'likes'}`,
    requestCount && `${requestCount} pending ${requestCount === 1 ? 'request' : 'requests'}`,
  ].filter(Boolean).join(', ');
  return tabs.map((tab) => {
    const { label, Icon } = destinations[tab];
    const active = tab === activeTab;
    const solid = active && (tab === 'MATCHES' || tab === 'LIKES');
    const count = tab === 'MATCHES' ? unreadCount : tab === 'LIKES' ? likesCount + requestCount : 0;
    const description = tab === 'MATCHES'
      ? `${count} unread ${count === 1 ? 'conversation' : 'conversations'}`
      : likesDescription;
    return (
      <button
        key={tab}
        type="button"
        onClick={() => onTabChange(tab)}
        {...(tab === 'SETTINGS'
          ? trackProps(UiElement.PROFILE_SETTINGS_OPEN)
          : trackProps(UiElement.NAV_TAB_SELECT, { value: APP_TAB_SCREEN[tab] }))}
        aria-label={label}
        aria-description={count > 0 ? description : undefined}
        aria-current={active ? 'page' : undefined}
        title={label}
        className={`group flex flex-1 md:flex-none flex-col items-center justify-center min-w-0 px-1 py-1.5 md:py-2 short-rail:h-[clamp(2.25rem,calc((100dvh-7rem)/6),2.75rem)] short-rail:py-0 gap-0.5 md:gap-1 rounded-xl cursor-pointer transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
          active
            ? 'text-tab-active font-bold'
            : 'text-neutral-600 dark:text-neutral-400 hover:text-text font-medium'
        }`}
      >
        <span className="relative flex size-8 items-center justify-center">
          <span className="motion-safe:transition-transform motion-safe:group-hover:scale-110 motion-safe:group-active:scale-95">
            {tab === 'PROFILE' && userPhoto ? (
              <MediaImage
                src={userPhoto}
                alt=""
                className={`rounded-full object-cover ${active ? 'size-7' : 'size-6'}`}
              />
            ) : (
              <Icon
                aria-hidden="true"
                className={ICON_SECTION.nav.icon}
                fill={solid ? 'currentColor' : 'none'}
                strokeWidth={
                  active ? ICON_SECTION.nav.activeStrokeWidth : ICON_SECTION.nav.inactiveStrokeWidth
                }
              />
            )}
          </span>
          {count > 0 && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-1 min-w-4 h-4 px-1 rounded-full ring-2 ring-surface-card bg-rose-600 text-white text-[10px] font-bold leading-4 tabular-nums"
            >
              {count > 99 ? '99+' : count}
            </span>
          )}
        </span>
        <span className="short-rail:sr-only text-[10px] min-[360px]:text-[11px] leading-3.5 tracking-tight">
          {label}
        </span>
      </button>
    );
  });
}
