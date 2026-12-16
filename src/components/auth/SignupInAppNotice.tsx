import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, Copy, Gift, Loader, ShieldCheck, Sparkles } from 'lucide-react';
import { IdentityApi } from '../../api/identity';
import {
  INVITATION_FEATURES,
  PHONE_BOUND_INVITE_NOTE,
  appRedeemLink,
  inviteUnavailableCopy,
  inviteUnavailableReason,
  invitePhoneBound,
  isInviteCode,
  placesLine,
  type InviteUnavailableReason,
} from '../../lib/invitation';
import { errorCode } from '../../lib/api-errors';
import { APP_STORE_LINKS, guessPlatform } from '../../config/signup.config';
import { AppleIcon, AndroidIcon } from '../common/BrandIcons';
import { SiteHeader } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { SOCIALS } from '../common/socials';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

/** Map a social label to the catalog's landing.social_link value set. */
function socialValue(label: string): string {
  const v = label.toLowerCase();
  return ['instagram', 'facebook', 'x', 'youtube', 'linkedin', 'tiktok', 'threads'].includes(v) ? v : 'other';
}

/**
 * Shown instead of the web registration flow, because accounts are created in the app.
 *
 * The reason is worth stating to the user rather than hiding: the first device holds the key that
 * unlocks message history, and only the apps can put that key into platform escrow (iCloud Keychain /
 * Android Block Store). An account created in a browser would have exactly one copy of that key, on a
 * platform with no escrow — so losing that browser would lose the history permanently.
 *
 * Signing IN on the web is unaffected, so this page always offers that route too.
 *
 * Layout intentionally mirrors `Login`: same header block, card, button hierarchy and footer, so
 * sign-up and sign-in read as one flow rather than two unrelated pages.
 */
export function SignupInAppNotice() {
  const navigate = useNavigate();
  const platform = guessPlatform();
  const androidFirst = platform === 'android';
  // An invitation link (`/redeem?code=…&from=…`): show it, and hand the code to the app.
  const [params] = useSearchParams();
  const rawCode = params.get('code')?.trim() ?? '';
  const code = isInviteCode(rawCode) ? rawCode : null;
  const from = (params.get('from') ?? '').trim().slice(0, 40);
  const [places, setPlaces] = useState<string | null>(null);
  /** ValidateInvite's `phoneBound`: the invite works only for the number it was sent to (never which). */
  const [phoneBound, setPhoneBound] = useState(false);
  // `checking` until Identity answers, so a used or expired invite never flashes a claim button;
  // `unverified` when it could not be asked (offline, a server fault): the app checks it again.
  const [check, setCheck] = useState<'checking' | 'valid' | 'unverified' | InviteUnavailableReason>('checking');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    setCheck('checking');
    IdentityApi.validateInvite(code)
      .then((res) => {
        if (cancelled) return;
        const r = res as { usedCount?: number; maxUses?: number };
        if (typeof r.maxUses === 'number') {
          setPlaces(r.maxUses >= 2_147_483_647 ? 'Open to everyone, for a limited time' : placesLine({ maxUses: r.maxUses, usedCount: r.usedCount ?? 0 }));
        }
        setPhoneBound(invitePhoneBound(res));
        setCheck('valid');
      })
      .catch((err: unknown) => {
        if (!cancelled) setCheck(inviteUnavailableReason(errorCode(err)) ?? 'unverified');
      });
    return () => {
      cancelled = true;
    };
  }, [code]);
  const unavailable =
    check === 'checking' || check === 'valid' || check === 'unverified'
      ? null
      : inviteUnavailableCopy(check, 'link', from);

  const primaryClass =
    'w-full py-3.5 sm:py-4 px-4 bg-accent text-white text-xs font-black uppercase tracking-[0.18em] sm:tracking-[0.3em] rounded hover:opacity-90 transition-opacity flex items-center justify-center gap-2 text-center';
  const secondaryClass =
    'w-full py-3 px-4 border border-border text-xs font-bold uppercase tracking-[0.18em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors flex items-center justify-center gap-2 text-center';

  // A store link is null until that listing is published: show "coming soon" instead of a store 404.
  const iosLink = APP_STORE_LINKS.ios ? (
    <a
      key="ios"
      href={APP_STORE_LINKS.ios}
      {...trackProps(UiElement.LANDING_OPEN_IN_APP)}
      className={androidFirst ? secondaryClass : primaryClass}
    >
      <AppleIcon className="w-4 h-4" /> Download for iPhone
    </a>
  ) : (
    <span key="ios" aria-disabled="true" className={`${secondaryClass} opacity-50 cursor-default`}>
      <AppleIcon className="w-4 h-4" /> iPhone app coming soon
    </span>
  );

  const androidLink = APP_STORE_LINKS.android ? (
    <a
      key="android"
      href={APP_STORE_LINKS.android}
      {...trackProps(UiElement.LANDING_OPEN_IN_APP)}
      className={androidFirst ? primaryClass : secondaryClass}
    >
      <AndroidIcon className="w-4 h-4" /> Download for Android
    </a>
  ) : (
    <span key="android" aria-disabled="true" className={`${secondaryClass} opacity-50 cursor-default`}>
      <AndroidIcon className="w-4 h-4" /> Android app coming soon
    </span>
  );

  return (
    <div className="min-h-dvh bg-bg flex flex-col">
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md"
        >
          {code && unavailable ? (
            <section
              aria-labelledby="invitation-title"
              className="mb-8 rounded-3xl p-5 sm:p-8 text-center space-y-5 border"
              style={{ background: '#0e0b10', borderColor: 'rgba(250,242,230,0.18)', color: '#faf2e6' }}
            >
              <p className="text-[10px] font-black uppercase tracking-[0.3em] opacity-60">
                <AlertCircle className="inline w-3.5 h-3.5 mr-1 -mt-0.5" aria-hidden="true" /> Invitation unavailable
              </p>
              <h1 id="invitation-title" className="text-3xl font-serif font-bold">
                {unavailable.title}
              </h1>
              {from ? (
                <p className="font-serif italic" style={{ color: '#e8c77a' }}>
                  {from} invited you to OneHook.
                </p>
              ) : null}
              <p
                role="status"
                className="w-full py-4 rounded-xl text-xs font-black uppercase tracking-[0.3em]"
                style={{ background: 'rgba(250,242,230,0.08)', border: '1px solid rgba(250,242,230,0.22)', color: 'rgba(250,242,230,0.75)' }}
              >
                {unavailable.badge}
              </p>
              <p className="text-sm opacity-80">{unavailable.detail}</p>
            </section>
          ) : code ? (
            <section
              aria-labelledby="invitation-title"
              className="mb-8 rounded-3xl p-5 sm:p-8 text-center space-y-5 border"
              style={{ background: '#0e0b10', borderColor: 'rgba(232,199,122,0.55)', color: '#faf2e6' }}
            >
              <p className="text-[10px] font-black uppercase tracking-[0.25em] sm:tracking-[0.3em]" style={{ color: '#e8c77a' }}>
                <Gift className="inline w-3.5 h-3.5 mr-1 -mt-0.5" aria-hidden="true" /> Private invitation
              </p>
              <h1 id="invitation-title" className="text-3xl sm:text-4xl font-serif font-bold">
                You&rsquo;re invited.
              </h1>
              <p className="font-serif italic" style={{ color: '#e8c77a' }}>
                {from || 'A OneHook member'} saved you a place on OneHook.
              </p>
              {places ? (
                <p className="text-xs font-bold" style={{ color: '#e8c77a' }}>
                  <Sparkles className="inline w-3.5 h-3.5 mr-1 -mt-0.5" aria-hidden="true" />
                  {places}. Claim it before it&rsquo;s gone.
                </p>
              ) : null}
              {phoneBound ? (
                <p className="text-xs" style={{ color: '#e8c77a' }} data-testid="invite-phone-bound">
                  {PHONE_BOUND_INVITE_NOTE}
                </p>
              ) : null}
              <ul className="text-left space-y-3 pt-2">
                {INVITATION_FEATURES.map((f) => (
                  <li key={f.title} className="flex gap-3">
                    <span aria-hidden="true" className="mt-1.5 w-2 h-2 rounded-full shrink-0" style={{ background: '#e8c77a' }} />
                    <span>
                      <span className="block text-sm font-bold">{f.title}</span>
                      <span className="block text-xs opacity-60">{f.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="rounded-2xl p-4 text-left space-y-2" style={{ background: 'rgba(250,242,230,0.06)', border: '1px solid rgba(232,199,122,0.45)' }}>
                <p className="text-[9px] font-black uppercase tracking-[0.25em]" style={{ color: '#e8c77a' }}>
                  Your invite code
                </p>
                <p className="font-mono text-xs break-all">{code}</p>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(code).then(() => setCopied(true));
                  }}
                  data-track-exempt="duplicate: part of claiming the invite; the app open is reported as landing.open_in_app"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold underline cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" /> {copied ? 'Copied' : 'Copy code'}
                </button>
              </div>
              {check === 'checking' ? (
                <p
                  role="status"
                  className="flex items-center justify-center gap-2 w-full py-4 rounded-xl text-xs font-black uppercase tracking-[0.3em] opacity-70"
                  style={{ border: '1px solid rgba(232,199,122,0.45)', color: '#e8c77a' }}
                >
                  <Loader className="w-4 h-4 animate-spin" aria-hidden="true" /> Checking your invite
                </p>
              ) : (
                <a
                  href={appRedeemLink(code)}
                  {...trackProps(UiElement.LANDING_OPEN_IN_APP)}
                  className="block w-full py-3.5 sm:py-4 px-4 rounded-xl text-xs font-black uppercase tracking-[0.18em] sm:tracking-[0.3em] hover:opacity-90 transition-opacity"
                  style={{ background: 'linear-gradient(135deg,#e8c77a,#b88a3b)', color: '#0e0b10' }}
                >
                  Claim my place in the app
                </a>
              )}
              <p className="text-[11px] opacity-60">
                Don&rsquo;t have the app yet? Get it below, then open this link again or paste the code.
              </p>
            </section>
          ) : (
            <div className="text-center mb-12 space-y-4">
              <h1 className="sr-only">Redeem your OneHook invite</h1>
              <p className="text-sm opacity-60 italic">
                New accounts are created in the OneHook app
              </p>
            </div>
          )}

          <div className="space-y-6 bg-white border border-border p-5 sm:p-10 shadow-sm">
            <div className="flex items-start gap-3 p-4 border border-border bg-bg/40 rounded">
              <ShieldCheck className="w-5 h-5 text-accent flex-shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-xs opacity-60 leading-relaxed">
                Your first device safeguards the key that unlocks your message history. The app can
                back that key up to your Apple or Google account — encrypted, so only you can use it
                — which a browser cannot do. It means replacing your phone never costs you your
                conversations.
              </p>
            </div>

            {androidFirst ? [androidLink, iosLink] : [iosLink, androidLink]}

            <div className="flex items-center gap-4">
              <div className="flex-1 border-t border-border" />
              <span className="text-xs opacity-30 font-mono">OR</span>
              <div className="flex-1 border-t border-border" />
            </div>

            <button
              type="button"
              onClick={() => navigate('/login')}
              {...trackProps(UiElement.LANDING_LOGIN)}
              className={secondaryClass}
            >
              Already have an account? Sign In
            </button>
          </div>

          <div className="mt-8 space-y-4">
            <p className="text-center text-xs opacity-40 italic">
              OneHook is invite-only. New here? Reach out on any of our channels and we&rsquo;ll help
              you get started.
            </p>

            <div className="flex flex-wrap items-center justify-center gap-5 opacity-50">
              {SOCIALS.map(({ label, href, Icon }) => (
                <a
                  key={label}
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`OneHook on ${label}`}
                  {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: socialValue(label) })}
                  className="hover:opacity-100 transition-opacity"
                >
                  <Icon className="w-[18px] h-[18px]" />
                </a>
              ))}
            </div>
          </div>
        </motion.div>
      </main>
      <SiteFooter compact />
    </div>
  );
}
