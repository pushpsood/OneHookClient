import { useState } from 'react';
import { Crown, Heart, Lock, SlidersHorizontal, Sparkles, Zap } from 'lucide-react';
import { subscriptionTierDisplayName } from 'onehook-api-client/membership';
import { SubscriptionTier } from '../../types';
import { UpgradeDialog } from '../../components/common/LockedFeature';
import { MembershipCompareModal } from '../profile/MembershipCompareModal';
import { CategoryChips } from './DiscoveryEmptyState';
import { DiscoveryCard, type DiscoveryProfileData } from './DiscoveryCard';
import { FALLBACK_PROFILE_IMAGE } from '../../utils/profile-image';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

const SNEAK_PEEK_CANDIDATE: DiscoveryProfileData = {
  id: 'sneak-peek-preview',
  displayName: 'Ananya',
  age: 27,
  currentLocation: 'Mumbai',
  verified: true,
  matchFinder: 'ONEHOOK_SUGGESTED',
  matchFinderLabel: 'OneHook Intelligence',
  reasoning: 'Shared taste for Sunday coffee runs, architecture walks & thoughtful conversation',
  photos: [FALLBACK_PROFILE_IMAGE],
  bio: 'Industrial designer who judges cafes by their playlists, natural light, and filter coffee.',
  work: 'Product Designer',
  height: "5'6\"",
  prompts: [
    {
      promptId: 'ideal_sunday',
      answer: 'Espresso on the balcony, a sketchbook, and an unhurried evening walk.',
    },
    {
      promptId: 'looking_for',
      answer: 'Someone curious, warm, and always up for a late-night drive for dessert.',
    },
  ],
  interests: ['Specialty coffee', 'Architecture', 'Cinema', 'Botanical gardens'],
  drinkingStatus: 'SOCIALLY',
  exercise: 'OFTEN',
  languages: ['English', 'Hindi'],
};

const NOOP = () => undefined;

/**
 * Curated Discovery sneak peek for tiers without web Discovery access (e.g. Must / Super).
 * Renders no live candidate data and issues zero `/matching/*` network calls: every click anywhere
 * in Discovery prompts the member to upgrade to Infinity to use discovery on the web.
 */
export function DiscoverySneakPeek() {
  const infinityTierName = subscriptionTierDisplayName(SubscriptionTier.INFINITY);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);

  const openUpgrade = () => setUpgradeOpen(true);

  return (
    <div className="h-full bg-bg text-text overflow-y-auto" data-testid="discovery-sneak-peek">
      {/* Sneak-peek banner & clickable preview surface: any click inside opens the upgrade dialog. */}
      <div
        role="presentation"
        onClick={openUpgrade}
        data-track-exempt="duplicate: sneak peek surface tap forwards to discover.upgrade_open"
        className="min-h-full cursor-pointer"
      >
        <div className="w-full max-w-[500px] mx-auto px-4 pt-3 pb-1">
          <div className="rounded-xl border border-border bg-surface-card px-3.5 py-2.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-7 h-7 rounded-full bg-accent/10 text-accent flex items-center justify-center shrink-0">
                <Crown className="w-3.5 h-3.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-text truncate">Discovery sneak peek</p>
                <p className="text-[11px] text-text-secondary truncate">
                  Upgrade to {infinityTierName} to use discovery on the web.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openUpgrade();
              }}
              {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
              className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-accent text-bg text-[11px] font-semibold hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Lock className="w-3 h-3" aria-hidden="true" />
              Upgrade
            </button>
          </div>
        </div>

        {/* Discovery header bar replica */}
        <div className="w-full max-w-[500px] mx-auto px-4 pt-2 pb-2 flex items-center justify-between gap-2 flex-wrap">
          <div role="tablist" aria-label="Discover mode preview" className="inline-flex p-0.5 rounded-full border border-border bg-surface">
            <button
              type="button"
              role="tab"
              aria-selected={true}
              onClick={(e) => {
                e.stopPropagation();
                openUpgrade();
              }}
              {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-accent text-bg cursor-pointer"
            >
              <Sparkles className={ICON_SECTION.toolbar.pillIcon} aria-hidden="true" /> Matches
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={(e) => {
                e.stopPropagation();
                openUpgrade();
              }}
              {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold text-text-secondary hover:text-text cursor-pointer"
            >
              <Heart className={ICON_SECTION.toolbar.pillIcon} aria-hidden="true" /> Likes
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openUpgrade();
              }}
              aria-label="Boost profile"
              {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
              className={ICON_SECTION.toolbar.pillButton}
            >
              <Zap className={ICON_SECTION.toolbar.pillIcon} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openUpgrade();
              }}
              aria-label="Discovery preferences"
              title="Discovery preferences"
              {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
              className={ICON_SECTION.toolbar.pillButton}
            >
              <SlidersHorizontal className={ICON_SECTION.toolbar.pillIcon} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Category chips + Sneak-peek Discovery card */}
        <div className="w-full max-w-[500px] mx-auto px-0 sm:px-4 pb-8">
          <div className="px-4 sm:px-0 pb-3">
            <CategoryChips
              value="ALL"
              available={['ALL']}
              onPick={() => openUpgrade()}
              trackAttrsFor={() => trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
            />
          </div>

          <div
            role="button"
            tabIndex={0}
            data-testid="discovery-sneak-peek-card"
            aria-label={`Discovery sneak peek — Upgrade to ${infinityTierName} to use discovery on the web`}
            onClick={(e) => {
              e.stopPropagation();
              openUpgrade();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openUpgrade();
              }
            }}
            {...trackProps(UiElement.DISCOVER_UPGRADE_OPEN)}
            className="relative cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent rounded-xl"
          >
            {/* Preview card stays visibly scrollable while blocking underlying match/telemetry handlers. */}
            <div aria-hidden="true" className="pointer-events-none select-none">
              <DiscoveryCard
                candidate={SNEAK_PEEK_CANDIDATE}
                isPreview={true}
                onPass={NOOP}
                onComment={NOOP}
                onRose={NOOP}
                rosesRemaining={2}
              />
            </div>
          </div>
        </div>
      </div>

      {upgradeOpen && (
        <UpgradeDialog
          feature="Discovery"
          tierName={infinityTierName}
          title={`Upgrade to ${infinityTierName} to use discovery on the web`}
          detail={`You're viewing a sneak peek of Discovery. Upgrade to ${infinityTierName} to browse full profiles, send likes and roses, and use discovery on the web.`}
          seePlansLabel="Compare plans"
          onSeePlans={() => {
            setUpgradeOpen(false);
            setCompareOpen(true);
          }}
          element={UiElement.DISCOVER_UPGRADE_OPEN}
          onClose={() => setUpgradeOpen(false)}
        />
      )}
      <MembershipCompareModal open={compareOpen} onClose={() => setCompareOpen(false)} />
    </div>
  );
}
