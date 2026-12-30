import { useNavigate } from 'react-router-dom';
import { Smartphone, X } from 'lucide-react';
import { useHeaderFit } from './useHeaderFit';
import { ProductMenu } from './ProductMenu';
import { PublicHeaderWordmark } from './BrandWordmark';
import { GetAppLink } from './GetAppLink';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** Public pages keep the title centred until either side needs more room. */
export function SiteHeader({ pageTitle, onApply }: { pageTitle?: string; onApply?: () => void }) {
  const navigate = useNavigate();
  const mobile = isMobileDevice();
  const products = pageTitle === 'Science' || pageTitle === 'Messenger';
  const { rowRef, brandRef, middleRef, actionsRef, compact } = useHeaderFit();

  return (
    <header className="sticky top-0 z-40 w-full border-b border-border bg-white/80 backdrop-blur-md">
      <div
        ref={rowRef}
        className={`relative max-w-7xl mx-auto flex flex-wrap items-center ${
          products ? 'oh-product-header gap-1 sm:gap-2' : 'gap-3 px-4 max-[320px]:gap-2 max-[320px]:px-2 sm:px-6 py-4'
        }`}
      >
        <div
          ref={brandRef}
          aria-hidden="true"
          className="invisible pointer-events-none absolute left-0 top-0 w-max"
        >
          <PublicHeaderWordmark />
        </div>
        {/* Equal flexible sides centre the middle. Their intrinsic minimums keep all
            three items in flow and let an off-centre title make room for the name. */}
        <div className="flex min-w-max flex-1">
          <button
            type="button"
            onClick={() => navigate('/')}
            aria-label="OneHook home"
            {...trackProps(UiElement.LANDING_HOME_LINK)}
            className="inline-flex min-h-9 min-w-9 items-center justify-center leading-none hover:opacity-80 transition-opacity"
          >
            <PublicHeaderWordmark textClassName={compact ? 'sr-only' : ''} />
          </button>
        </div>
        {pageTitle && (
          <div ref={middleRef} className="flex w-max shrink-0">
            {products ? (
              <nav aria-label="OneHook products" className="flex">
                <ProductMenu />
              </nav>
            ) : (
              <div className="whitespace-nowrap text-xs sm:text-sm font-black uppercase tracking-[0.2em] opacity-70">
                {pageTitle}
              </div>
            )}
          </div>
        )}
        <div className="flex min-w-max flex-1 justify-end">
          {mobile ? (
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              <div ref={actionsRef} className="flex">
                <GetAppLink
                  aria-label="Open in app"
                  className={`inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 bg-accent text-white text-[10px] font-black uppercase tracking-[0.2em] rounded-full hover:opacity-90 transition-opacity whitespace-nowrap ${
                    products ? 'max-md:size-9 max-md:justify-center max-md:px-0' : ''
                  }`}
                >
                  <Smartphone className={ICON_SECTION.header.pillIcon} />
                  {products ? (
                    <span className="hidden md:inline">Open in app</span>
                  ) : (
                    <>
                      <span className={pageTitle ? 'max-[430px]:hidden' : 'max-[359px]:hidden'}>
                        Open in app
                      </span>
                      <span
                        className={
                          pageTitle ? 'hidden max-[430px]:inline' : 'hidden max-[359px]:inline'
                        }
                      >
                        App
                      </span>
                    </>
                  )}
                </GetAppLink>
              </div>
              {/* once the name has collapsed to the logo, also offer a plain way back home */}
              {compact && (
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  aria-label="Close and return home"
                  {...trackProps(UiElement.LANDING_HOME_LINK)}
                  className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border opacity-60 transition-all hover:bg-black/5 hover:opacity-100 ${products ? 'max-[420px]:hidden' : ''}`}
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
      </div>
    </header>
  );
}
