import type { ReactNode } from 'react';
import type { DiscoveryCategory } from '../../api/matching';
import { LockIcon } from '../../components/common/LockedFeature';

/**
 * Presentational pieces of Discover's empty ("no one new") state, shared by the real Discover screen
 * (DiscoveryView) and the chat-only member's locked preview of it (MatchingIntroView), so the two
 * stay identical. Neither piece calls an API or tracks anything itself: the owner passes behaviour
 * and telemetry in.
 */

export const CATEGORY_LABELS: Record<DiscoveryCategory, string> = {
  ALL: 'For you',
  PROFILE_MATCH: 'Matches your preferences',
  ONEHOOK_SUGGESTED: 'Mr. OneHook picks',
  SIMILAR: 'Similar to your likes',
};

const SHORT_LABELS: Record<DiscoveryCategory, string> = {
  ALL: 'For you',
  PROFILE_MATCH: 'Preferences',
  ONEHOOK_SUGGESTED: 'Mr.OneHook',
  SIMILAR: 'Similar',
};

/** Every discovery category, in display order. */
export const ALL_CATEGORIES: DiscoveryCategory[] = [
  'ALL',
  'PROFILE_MATCH',
  'ONEHOOK_SUGGESTED',
  'SIMILAR',
];

/**
 * The discovery category chips. Categories outside `available` (from the backend, by tier) stay
 * visible with a lock. `onPick` gets whether the chip is open; `trackAttrsFor` gives each chip's
 * telemetry attributes (a `trackProps(...)` result).
 */
export function CategoryChips({
  value,
  available,
  onPick,
  trackAttrsFor,
}: {
  value: DiscoveryCategory;
  available: DiscoveryCategory[];
  onPick: (option: DiscoveryCategory, open: boolean) => void;
  trackAttrsFor: (option: DiscoveryCategory, open: boolean) => Record<string, string>;
}) {
  const open = new Set<DiscoveryCategory>(available.length ? available : ['ALL']);
  const options = [...ALL_CATEGORIES, ...available.filter((c) => !ALL_CATEGORIES.includes(c))];
  return (
    <div
      role="tablist"
      aria-label="Discovery category"
      className="flex w-full max-w-[468px] justify-between border-b border-border gap-1"
    >
      {options.map((option) => {
        const isOpen = open.has(option);
        const trackAttrs = trackAttrsFor(option, isOpen);
        const label = CATEGORY_LABELS[option] ?? option;
        return (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={isOpen && option === value}
            aria-label={isOpen ? label : `${label}, locked`}
            title={label}
            data-locked={!isOpen || undefined}
            onClick={() => onPick(option, isOpen)}
            {...trackAttrs}
            className="inline-flex justify-center items-center gap-0.5 min-[400px]:gap-1 min-h-11 min-w-11 -mb-px border-b-2 border-transparent text-[10px] min-[360px]:text-[11px] min-[410px]:text-xs sm:text-[13px] font-medium text-neutral-600 dark:text-neutral-400 aria-selected:border-accent aria-selected:text-text aria-selected:font-semibold hover:text-text cursor-pointer transition-colors"
          >
            {!isOpen && <LockIcon className="size-2.5 min-[400px]:size-3 shrink-0" />}
            {SHORT_LABELS[option] ?? label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Discover's empty state: the category chips above a centred title and message. `children` (the
 * preview's buttons) go under the message; the real screen passes none.
 */
export function DiscoveryEmptyState({
  chips,
  title,
  message,
  titleId,
  children,
}: {
  chips: ReactNode;
  title: ReactNode;
  message: ReactNode;
  titleId?: string;
  children?: ReactNode;
}) {
  return (
    <div className="min-h-full flex flex-col items-center justify-center bg-bg text-text p-4 sm:p-6 gap-6">
      {chips}
      <div className="max-w-sm w-full text-center space-y-3">
        <h2 id={titleId} className="text-lg font-semibold text-text">
          {title}
        </h2>
        <p className="text-sm text-text-secondary">{message}</p>
        {children}
      </div>
    </div>
  );
}
