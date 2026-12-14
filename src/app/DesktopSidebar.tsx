import { useState } from 'react';
import { Compass, MessageCircle, Heart, Settings, LogOut, User } from 'lucide-react';
import { MediaImage } from '../components/common/MediaImage';
import type { AppTab } from '../lib/app-mode';
import type { UserProfile } from '../types';
import { UiElement, APP_TAB_SCREEN, trackProps } from '../lib/analytics/analytics';
import { ownAvatar } from '../lib/profile-model';
import { ICON_SECTION } from '../lib/icon-tokens';

interface DesktopSidebarProps {
  activeTab: AppTab;
  /** Tabs the shell has for the member's matching mode (lib/app-mode.ts `appTabsFor`). */
  tabs: readonly AppTab[];
  onTabChange: (tab: AppTab) => void;
  currentUser: UserProfile | null;
  likesCount?: number;
  unreadCount?: number;
  onLogout: () => void;
  onOpenSettings?: () => void;
  onOpenSearch?: () => void;
  onOpenCreate?: () => void;
}

export function DesktopSidebar({
  activeTab,
  tabs,
  onTabChange,
  currentUser,
  likesCount = 0,
  unreadCount = 0,
  onLogout,
}: DesktopSidebarProps) {
  const [isHovered, setIsHovered] = useState(false);

  const handleMouseEnter = () => setIsHovered(true);
  const handleMouseLeave = () => setIsHovered(false);
  const handleWheel = () => setIsHovered(true);

  const userPhoto = ownAvatar(currentUser);

  const navItems = [
    {
      // Chat-only members only (appTabsFor): the locked Discover preview, so it carries the Discover
      // item's label and icon.
      id: 'MATCHING_INTRO' as AppTab,
      label: 'Discover',
      icon: Compass,
      badge: 0,
    },
    {
      id: 'DISCOVERY' as AppTab,
      label: 'Discover',
      icon: Compass,
      badge: 0,
    },
    {
      id: 'MATCHES' as AppTab,
      label: 'Messages',
      icon: MessageCircle,
      badge: unreadCount,
    },
    {
      id: 'LIKES' as AppTab,
      label: 'Likes',
      icon: Heart,
      badge: likesCount,
    },
    {
      id: 'PROFILE' as AppTab,
      label: 'Profile',
      isProfile: true,
      badge: 0,
    },
    {
      id: 'SETTINGS' as AppTab,
      label: 'Settings',
      icon: Settings,
      badge: 0,
    },
  ].filter((item) => tabs.includes(item.id));

  return (
    <div
      className="hidden md:block relative w-18 shrink-0 select-none z-30"
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onWheel={handleWheel}
      onScroll={handleWheel}
    >
      <aside
        onKeyDown={(e) => {
          if (e.key === 'Escape') setIsHovered(false);
        }}
        data-track-exempt="gesture: Escape key collapses the hover-expanded sidebar without triggering a navigation action"
        className={`flex flex-col h-[calc(100dvh-3.5rem)] max-h-[calc(100dvh-3.5rem)] overflow-y-auto no-scrollbar fixed top-14 left-0 bg-surface-card border-r border-border py-4 pb-12 px-2.5 z-30 transition-all duration-250 ease-out select-none ${
          isHovered ? 'w-60 shadow-2xl' : 'w-18'
        }`}
      >
        {/* Navigation items: Discover, Messages, Likes, Profile + Log out (vertically centered when space allows) */}
        <div className="flex flex-col justify-center gap-2 my-auto w-full shrink-0">
          <nav className="flex flex-col gap-1.5" aria-label="Main Navigation">
            {navItems.map((item, idx) => {
              const isActive = activeTab === item.id;
              const Icon = item.icon;

              return (
                <button
                  key={`${item.label}-${idx}`}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  {...(item.id === 'SETTINGS'
                    ? trackProps(UiElement.PROFILE_SETTINGS_OPEN)
                    : trackProps(UiElement.NAV_TAB_SELECT, { value: APP_TAB_SCREEN[item.id] }))}
                  className={`relative flex items-center ${
                    isHovered ? 'justify-start px-3' : 'justify-center px-0'
                  } py-3 rounded-xl transition-all group cursor-pointer ${
                    isActive
                      ? 'font-bold text-text bg-surface-hover'
                      : 'text-text hover:bg-surface-hover font-normal'
                  }`}
                  aria-label={item.label}
                  title={!isHovered ? item.label : undefined}
                >
                  {/* Icon or Avatar */}
                  <div className="relative flex items-center justify-center shrink-0">
                    {item.isProfile ? (
                      <div
                        className={`w-6 h-6 rounded-full overflow-hidden border ${
                          isActive ? 'ring-2 ring-accent border-transparent' : 'border-border'
                        }`}
                      >
                        {userPhoto ? (
                          <MediaImage
                            src={userPhoto}
                            alt={currentUser?.name || 'Profile'}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full bg-surface flex items-center justify-center">
                            <User className={ICON_SECTION.nav.fallbackUserIcon} aria-hidden="true" />
                          </div>
                        )}
                      </div>
                    ) : (
                      <Icon
                        className={`${ICON_SECTION.nav.icon} transition-transform group-hover:scale-105`}
                        strokeWidth={
                          isActive
                            ? ICON_SECTION.nav.activeStrokeWidth
                            : ICON_SECTION.nav.inactiveStrokeWidth
                        }
                        fill="none"
                      />
                    )}

                    {/* Badge */}
                    {item.badge > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-4.5 px-1 bg-red-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center border-2 border-surface-card">
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    )}
                  </div>

                  {/* Text Label: shown only when hovered/scrolled on the side */}
                  {isHovered && (
                    <span className="ml-4 text-sm tracking-tight truncate animate-in fade-in duration-150">
                      {item.label}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Subtle separator */}
          <div className="h-[1px] bg-border/60 my-1 mx-1" />

          {/* Log out — takes the place of the former three-line menu. This control OPENS the logout
              confirmation dialog (it does not sign out directly), so it is reported as the nav-rail
              menu/dialog opener; the dialog's own "Log out" / "Keep me signed in" actions are tracked
              with settings.sign_out by LogoutConfirmDialog. */}
          <button
            type="button"
            onClick={onLogout}
            {...trackProps(UiElement.NAV_MENU_OPEN)}
            className={`w-full flex items-center ${
              isHovered ? 'justify-start px-3' : 'justify-center px-0'
            } py-3 rounded-xl transition-all text-red-500 hover:bg-surface-hover font-normal cursor-pointer`}
            title={!isHovered ? 'Log out' : undefined}
          >
            <div className="relative flex items-center justify-center shrink-0">
              <LogOut className={ICON_SECTION.nav.icon} strokeWidth={ICON_SECTION.nav.inactiveStrokeWidth} />
            </div>
            {isHovered && (
              <span className="ml-4 text-sm tracking-tight animate-in fade-in duration-150">Log out</span>
            )}
          </button>
        </div>
      </aside>
    </div>
  );
}
