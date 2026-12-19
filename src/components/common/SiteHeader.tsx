import { useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Smartphone, X } from 'lucide-react';
import { ProductMenu } from './ProductMenu';
import { BrandWordmark } from './BrandWordmark';
import { GetAppLink } from './GetAppLink';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** The long-form story pages share one header layout (see `fitTitles`). */
export const STORY_PAGE_TITLES = ['Science', 'Messenger'] as const;

/**
 * Lightweight top header used on standalone pages (login, redeem, legal pages). The brand
 * mark returns to the landing page. On mobile devices an "Open in app" action
 * appears on the right so users can jump into the native app.
 * 
 * @param pageTitle - Optional page title to display in the center (e.g., "Privacy", "Terms", "Pricing")
 * @param onApply - Optional callback for Apply button (e.g., on Careers page). Shows button next to close button.
 * @param fitTitles - Sibling pages that should share one header layout. The full-or-compact choice is
 *   made for the widest of these titles, so every page in the group switches at the same width.
 */
export function SiteHeader({
  pageTitle,
  onApply,
  fitTitles,
}: {
  pageTitle?: string;
  onApply?: () => void;
  fitTitles?: readonly string[];
}) {
  const navigate = useNavigate();
  const mobile = isMobileDevice();
  const products = STORY_PAGE_TITLES.some((title) => title === pageTitle);

  // While everything fits: full "logo + ONEHOOK." wordmark, title centred. If the centred title
  // would touch the wordmark or the actions on the right (e.g. "Open in app"), drop the name to the
  // logo alone and move the title to sit left-aligned next to it. Decided from hidden measuring
  // copies and the *centred* position, so moving the title never feeds back into the decision.
  const rowRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const measureTitleRef = useRef<HTMLDivElement>(null);
  const fitKey = (fitTitles ?? []).join('|');
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure) return;
    const check = () => {
      const cs = getComputedStyle(row);
      const rowBox = row.getBoundingClientRect();
      const left = rowBox.left + (parseFloat(cs.paddingLeft) || 0);
      const actionsLeft = actionsRef.current?.getBoundingClientRect().left ?? rowBox.right;
      const GAP = 16;
      const markRight = left + measure.scrollWidth;
      // The widest of the measured titles (this page's, plus any sibling pages sharing the layout).
      const titleW = Math.max(
        0,
        ...[...(measureTitleRef.current?.children ?? [])].map((el) => (el as HTMLElement).scrollWidth)
      );
      let next: boolean;
      if (titleW) {
        const centre = rowBox.left + rowBox.width / 2;
        const titleLeft = centre - titleW / 2;
        const titleRight = centre + titleW / 2;
        next = markRight + GAP > titleLeft || titleRight + GAP > actionsLeft;
      } else {
        next = markRight + GAP > actionsLeft;
      }
      setCompact((prev) => (prev === next ? prev : next));
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(row);
    if (actionsRef.current) ro.observe(actionsRef.current);
    window.addEventListener('resize', check);
    document.fonts?.ready.then(check).catch(() => undefined);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [pageTitle, fitKey]);

  return (
    <header className="sticky top-0 z-40 w-full border-b border-border bg-white/80 backdrop-blur-md">
      <div ref={rowRef} className={`relative max-w-7xl mx-auto flex items-center justify-between ${products ? 'oh-product-header' : 'px-6 py-4'}`}>
        {/* invisible measuring copy of the full wordmark (same classes) */}
        <div ref={measureRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 w-max">
          <BrandWordmark className="text-xl sm:text-2xl font-bold tracking-tighter uppercase whitespace-nowrap" />
        </div>
        {pageTitle && (
          <div ref={measureTitleRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 w-max whitespace-nowrap text-xs sm:text-sm font-black uppercase tracking-[0.2em]">
            {products ? <div className="w-max"><ProductMenu measure /></div> : [pageTitle, ...(fitTitles ?? [])].map((t, i) => (
              <div key={`${i}-${t}`} className="w-max">
                {t}
              </div>
            ))}
          </div>
        )}
        <div className={`flex min-w-0 items-center gap-3 ${products ? '' : 'pr-3'}`}>
          <button
            type="button"
            onClick={() => navigate('/')}
            aria-label="OneHook home"
            {...trackProps(UiElement.LANDING_HOME_LINK)}
            className={`flex shrink-0 items-center leading-none hover:opacity-80 transition-opacity ${products ? 'max-sm:w-9 max-sm:justify-center' : ''}`}
          >
            <BrandWordmark
              className="text-xl sm:text-2xl font-bold tracking-tighter uppercase whitespace-nowrap"
              textClassName={compact ? 'sr-only' : ''}
            />
          </button>
          {/* compact: the title sits left-aligned beside the logo */}
          {pageTitle && !products && compact && (
            <div className="min-w-0 truncate text-xs sm:text-sm font-black uppercase leading-none tracking-[0.2em] opacity-70">{pageTitle}</div>
          )}
        </div>

        {/* Optional page title in center (while there's room) */}
        {products ? (
          <nav aria-label="OneHook products" className={compact ? 'flex' : 'absolute left-1/2 flex -translate-x-1/2'}>
            <ProductMenu />
          </nav>
        ) : pageTitle && !compact && (
          <div className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-xs sm:text-sm font-black uppercase tracking-[0.2em] opacity-70">
            {pageTitle}
          </div>
        )}

        {mobile ? (
          <div ref={actionsRef} className="flex shrink-0 items-center gap-2 sm:gap-3">
            {/* Mobile menu: Open-in-app (store when live, else the homepage get-app section) */}
            <GetAppLink
              aria-label="Open in app"
              className={`inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 bg-accent text-white text-[10px] font-black uppercase tracking-[0.2em] rounded-full hover:opacity-90 transition-opacity whitespace-nowrap ${products ? 'max-sm:size-9 max-sm:justify-center max-sm:px-0' : ''}`}
            >
              <Smartphone className={ICON_SECTION.header.pillIcon} />{' '}
              {products ? (
                <span className="hidden sm:inline">Open in app</span>
              ) : (
                <>
                  <span className={pageTitle && compact ? 'max-[430px]:hidden' : 'max-[359px]:hidden'}>Open in app</span>
                  <span className={pageTitle && compact ? 'hidden max-[430px]:inline' : 'hidden max-[359px]:inline'}>App</span>
                </>
              )}
            </GetAppLink>
            {/* once the name has collapsed to the logo, also offer a plain way back home */}
            {compact && (
              <button
                type="button"
                onClick={() => navigate('/')}
                aria-label="Close and return home"
                {...trackProps(UiElement.LANDING_HOME_LINK)}
                className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border opacity-60 transition-all hover:bg-black/5 hover:opacity-100 ${products ? 'max-[400px]:hidden' : ''}`}
              >
                <X className={ICON_SECTION.header.icon} />
              </button>
            )}
          </div>
        ) : (
          <div ref={actionsRef} className="flex shrink-0 items-center gap-4">
            {/* Desktop nav */}
            {onApply && (
              <button
                type="button"
                onClick={onApply}
                {...trackProps(UiElement.LANDING_CAREERS_APPLY)}
                className="text-[10px] font-black uppercase tracking-[0.25em] px-4 py-2 bg-accent text-white rounded-full hover:opacity-90 transition-opacity"
              >
                Apply
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/')}
              aria-label="Close and return home"
              {...trackProps(UiElement.LANDING_HOME_LINK)}
              className="inline-flex items-center justify-center w-9 h-9 rounded-full border border-border opacity-60 hover:opacity-100 hover:bg-black/5 transition-all"
            >
              <X className={ICON_SECTION.header.icon} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
