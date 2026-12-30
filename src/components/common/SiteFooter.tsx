import type { ComponentType } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Smartphone } from 'lucide-react';
import { BrandWordmark } from './BrandWordmark';
import { SOCIALS } from './socials';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

type SocialIcon = ComponentType<{ className?: string }>;

/** OneHook is a brand of Saha Equation Technologies (OPC) Private Limited. */
export const PARENT_COMPANY = {
  name: 'Saha Equation Technologies',
  url: 'https://sahaequation.com',
} as const;

/** Map a social label to the catalog's landing.social_link value set. */
function socialValue(label: string): string {
  const v = label.toLowerCase();
  return ['instagram', 'facebook', 'x', 'youtube', 'linkedin', 'tiktok', 'threads'].includes(v) ? v : 'other';
}

function renderSocial({ label, href, Icon }: { label: string; href: string; Icon: SocialIcon }) {
  return (
    <a
      key={label}
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={`OneHook on ${label}`}
      {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: socialValue(label) })}
      className="opacity-60 hover:opacity-100 transition-opacity"
    >
      <Icon className="w-[18px] h-[18px]" />
    </a>
  );
}

/**
 * Shared site footer used on the landing page and the legal pages (Privacy,
 * Terms, Contact). Section links (Philosophy / How it works / Get the app)
 * scroll in-page when already on the landing page, otherwise they navigate to
 * the landing page with a hash so it can scroll to the right section.
 */
export function SiteFooter({ compact = false, inApp = false }: { compact?: boolean; inApp?: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();

  const goToSection = (id: string) => {
    if (location.pathname === '/') {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
    } else {
      navigate(`/#${id}`);
    }
  };

  // Compact footer (auth pages, and inside the signed-in app with `inApp`): just legal links +
  // copyright, no Made-in-India strip.
  if (compact) {
    return (
      <footer
        className={
          inApp
            ? 'shrink-0 py-3 short-rail:py-1 px-4 sm:px-6 border-t border-border bg-surface-card text-text'
            : 'sm:sticky sm:bottom-0 z-40 py-5 sm:py-6 px-4 sm:px-6 border-t border-border bg-white'
        }
      >
        {/* In the app it lines up with the header: edge to edge, the same side padding as the logo. */}
        <div
          className={`${inApp ? 'w-full' : 'max-w-6xl mx-auto'} flex flex-col sm:flex-row items-center justify-between gap-3 text-[11px] opacity-50`}
        >
          <p className="text-center sm:text-left">
            © 2026 OneHook.
            {!inApp && (
              <>
                {' '}All rights reserved.{' '}
                <span className="whitespace-nowrap">
                  A{' '}
                  <a
                    href={PARENT_COMPANY.url}
                    target="_blank"
                    rel="noopener"
                    {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: 'other' })}
                    className="underline underline-offset-2 hover:opacity-100 transition-opacity"
                  >
                    {PARENT_COMPANY.name}
                  </a>{' '}
                  company
                </span>
              </>
            )}
          </p>
          <div className="flex items-center gap-6">
            <Link to="/privacy" {...trackProps(UiElement.LANDING_POLICY_LINK)} className="hover:opacity-100 transition-opacity">
              Privacy
            </Link>
            <Link to="/terms" {...trackProps(UiElement.LANDING_POLICY_LINK)} className="hover:opacity-100 transition-opacity">
              Terms
            </Link>
            <Link to="/contact" {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'contact' })} className="hover:opacity-100 transition-opacity">
              Contact
            </Link>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className="py-12 px-4 sm:px-6 bg-white border-t border-border" data-mr-onehook-hide="">
      <div className="max-w-6xl mx-auto flex flex-col md:flex-row justify-between items-center gap-8 text-sm opacity-60">
        <div className="text-center md:text-left">
          <BrandWordmark className="font-bold uppercase tracking-widest mb-2 text-sm" />
          <p>
            <span className="whitespace-nowrap">One connection.</span>{' '}
            <span className="whitespace-nowrap">Zero distractions.</span>
          </p>
        </div>

        {/* two groups: explore OneHook, then the company / legal links */}
        <nav aria-label="Footer" className="flex flex-col items-center gap-4">
          {/* two groups that never split: a group that doesn't fit moves to the next line whole.
              The divider only shows where both groups sit on one line. */}
          <div className="flex flex-wrap justify-center items-center gap-x-10 gap-y-3 xl:gap-x-8">
            <span className="inline-flex flex-wrap justify-center items-center gap-x-6 gap-y-2 md:gap-x-8">
              <Link to="/science"
                {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'science' })}
                className="hover:opacity-100 transition-opacity"
              >
                Science
              </Link>
              <Link to="/messenger" {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'messenger' })} className="hover:opacity-100 transition-opacity">
                Messenger
              </Link>
              <Link to="/pricing" {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'pricing' })} className="hover:opacity-100 transition-opacity">
                Pricing
              </Link>
            </span>
            <span aria-hidden="true" className="hidden h-4 w-px bg-current opacity-30 xl:block" />
            <span className="inline-flex flex-wrap justify-center items-center gap-x-6 gap-y-2 md:gap-x-8">
              <button onClick={() => goToSection('philosophy')} {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'philosophy' })} className="hover:opacity-100 transition-opacity">
                Philosophy
              </button>
              <button onClick={() => goToSection('features')} {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'how_it_works' })} className="hover:opacity-100 transition-opacity">
                How it works
              </button>
              <button onClick={() => goToSection('under-the-hood')} {...trackProps(UiElement.LANDING_SECTION_NAV, { value: 'under_the_hood' })} className="hover:opacity-100 transition-opacity">
                Intelligence
              </button>
            </span>
          </div>
          <div className="flex flex-wrap justify-center items-center gap-x-6 gap-y-3 md:gap-x-8 text-[13px] opacity-80">
            <Link to="/privacy" {...trackProps(UiElement.LANDING_POLICY_LINK)} className="hover:opacity-100 transition-opacity">
              Privacy
            </Link>
            <Link to="/terms" {...trackProps(UiElement.LANDING_POLICY_LINK)} className="hover:opacity-100 transition-opacity">
              Terms
            </Link>
            <Link to="/contact" {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'contact' })} className="hover:opacity-100 transition-opacity">
              Contact
            </Link>
            <Link to="/careers" {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'careers' })} className="hover:opacity-100 transition-opacity">
              Careers
            </Link>
          </div>
        </nav>

        <div className="text-center md:text-right">
          <p>
            <span className="whitespace-nowrap">© 2026 OneHook.</span>{' '}
            <span className="whitespace-nowrap">All rights reserved.</span>
          </p>
          {/* Parent company. A followed link (no rel="nofollow") so search engines connect the
              brand to sahaequation.com. Tracked as an outbound "other" link until the catalog has a
              dedicated id. */}
          <p className="mt-1 text-xs">
            A{' '}
            <a
              href={PARENT_COMPANY.url}
              target="_blank"
              rel="noopener"
              {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: 'other' })}
              className="underline underline-offset-2 hover:opacity-100 transition-opacity"
            >
              {PARENT_COMPANY.name}
            </a>{' '}
            company
          </p>
        </div>
      </div>

      {/* Its own row: "Get the app" in the centre, the social icons split evenly either side */}
      <div className="max-w-6xl mx-auto mt-10 flex flex-wrap sm:flex-nowrap items-center justify-center gap-x-4 gap-y-4 sm:gap-6">
        <div className="flex sm:flex-1 items-center justify-center sm:justify-end gap-3 sm:gap-5 order-2 sm:order-1">
          {SOCIALS.slice(0, Math.ceil(SOCIALS.length / 2)).map(renderSocial)}
        </div>
        <button
          onClick={() => goToSection('get-app')}
          {...trackProps(UiElement.LANDING_OPEN_IN_APP)}
          className="order-1 sm:order-2 w-full sm:w-auto justify-center inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-4 py-2.5 bg-accent text-white rounded-full text-[10px] sm:text-[11px] font-black uppercase tracking-[0.16em] sm:tracking-[0.2em] hover:opacity-90 transition-opacity"
        >
          <Smartphone className="w-3.5 h-3.5" /> Get the app
        </button>
        <div className="flex sm:flex-1 items-center justify-center sm:justify-start gap-3 sm:gap-5 order-3">
          {SOCIALS.slice(Math.ceil(SOCIALS.length / 2)).map(renderSocial)}
        </div>
      </div>

      <div className="max-w-6xl mx-auto mt-10 pt-8 border-t border-border flex items-center justify-center">
        <p className="inline-flex flex-wrap items-center justify-center text-center gap-x-2 gap-y-1 text-xs sm:text-sm font-bold uppercase tracking-[0.18em] sm:tracking-[0.3em] opacity-70">
          Made in India
          <span aria-hidden="true" className="text-sm sm:text-base leading-none">🇮🇳</span>
          for the world
        </p>
      </div>
    </footer>
  );
}
