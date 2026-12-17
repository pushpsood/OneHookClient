import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { AlertCircle, Loader } from 'lucide-react';
import { IdentityApi } from '../../api/identity';
import { useToast } from '../common/Toast';
import { SiteHeader } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { Seo } from '../common/Seo';
import { ROUTE_SEO } from '../../config/seo-routes';
import { SOCIALS } from '../common/socials';
import { WEB_SIGNUP_ENABLED } from '../../config/signup.config';
import { SignupInAppNotice } from './SignupInAppNotice';
import { errorCode, errorMessage } from '../../lib/api-errors';
import {
  PHONE_BOUND_INVITE_NOTE,
  inviteUnavailableCopy,
  inviteUnavailableReason,
} from '../../lib/invitation';
import {
  REGISTRATION_REFUSAL_COPY,
  REGISTRATION_SIGN_IN_INSTEAD,
  REGISTRATION_SIGN_IN_LABEL,
  codeRefusal,
  codeRefusalReason,
  registrationRefusalReason,
} from '../../lib/registration-code';
import { lockedLabel, smsCodeRefusal } from '../../lib/sms-code-request';
import { useSendLock } from '../../hooks/use-send-lock';
import { PhoneNumberInput } from '../common/PhoneNumberInput';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { StateApi } from '../../api/state';
import { useAppStore } from '../../store/app-store';
import {
  EXISTING_ACCOUNT_COPY,
  accountUnavailableMessage,
  registrationOutcome,
  signInRefusalMessage,
  signInRestriction,
} from '../../lib/existing-account';
import { registrationRestriction, restrictedLocationState } from '../../lib/account-restricted';

type Step = 'invite' | 'phone' | 'otp' | 'welcome';

/**
 * Invite-gated registration.
 *
 * Design philosophy (see OneHookBackend/packages/identity): OneHook is
 * invite-only and phone-first. A new member:
 *   1. validates their invite code           (GET  /identity/invite/validate/{code})
 *   2. requests an SMS OTP for their phone    (POST /identity/auth/register/phone/request-otp)
 *   3. registers with phone + otp + invite    (POST /identity/auth/register/phone)
 * Registration returns a user in ONBOARDING with a single-use sign-in ticket, so the member is signed
 * in without a second code and goes on to complete their profile (without a ticket, or if it is
 * refused, they sign in on the Login screen).
 */
export function RedeemInvite() {
  // Accounts are created in the app, so the first device can put the history key into platform
  // escrow. The flow below is retained because it is the same contract the native clients drive.
  // See config/signup.config.ts and OneHookBackend/docs/account-key-recovery.md §3.
  return (
    <>
      <Seo {...ROUTE_SEO['/redeem']} path="/redeem" />
      {WEB_SIGNUP_ENABLED ? <RedeemInviteFlow /> : <SignupInAppNotice />}
    </>
  );
}

/** An unusable invite's message (`INVITE_*` codes), or null for any other error. */
function inviteErrorMessage(err: unknown): string | null {
  const reason = inviteUnavailableReason(errorCode(err));
  if (!reason) return null;
  const copy = inviteUnavailableCopy(reason, 'code');
  return `${copy.title}. ${copy.detail}`;
}

function RedeemInviteFlow() {
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [step, setStep] = useState<Step>('invite');
  const [inviteCode, setInviteCode] = useState('');
  /** ValidateInvite said the invite works only for the number it was sent to (never which number). */
  const [phoneBound, setPhoneBound] = useState(false);
  const [phoneDraft, setPhoneDraft] = useState<{ e164: string; isValid: boolean }>({ e164: '', isValid: false });
  /** The number to send the code to (E.164), once the field holds a complete one. */
  const phone = phoneDraft.isValid ? phoneDraft.e164 : '';
  /** Send and Resend stay disabled until the `retryAt` of a refused request (lib/sms-code-request.ts). */
  const sendLock = useSendLock();
  const lock = phone ? sendLock.lockFor(phone) : null;
  const [otp, setOtp] = useState('');
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(true);
  const setAuthenticated = useAppStore((state) => state.setAuthenticated);
  /** The number already had an account and the member is now signed in to it: unfinished or set up. */
  const [welcome, setWelcome] = useState<{ unfinished: boolean } | null>(null);
  /**
   * The sign-in screen's action label, when offered: signing in to the existing account failed, or a
   * simultaneous registration of the number won (REGISTRATION_IN_PROGRESS).
   */
  const [offerSignIn, setOfferSignIn] = useState<string | null>(null);
  /** The code was refused: `retype` selects it for another try, `resend` points at a new code. */
  const [codeRefused, setCodeRefused] = useState<'retype' | 'resend' | null>(null);
  const otpRef = useRef<HTMLInputElement>(null);
  const resendRef = useRef<HTMLButtonElement>(null);

  // After a refused code (once the form is enabled again), put the person where the next step is.
  useEffect(() => {
    if (loading || resendLoading || step !== 'otp') return;
    if (codeRefused === 'retype') {
      otpRef.current?.focus();
      otpRef.current?.select();
    } else if (codeRefused === 'resend') {
      resendRef.current?.focus();
    }
  }, [codeRefused, loading, resendLoading, step]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const handleValidateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (!inviteCode.trim()) {
        throw new Error('Please enter your invite code');
      }
      const validated = await IdentityApi.validateInvite(inviteCode.trim());
      setPhoneBound(validated.phoneBound === true);
      showToast('Invite valid! Verify your phone to continue.', 'success');
      setStep('phone');
    } catch (err) {
      const message = inviteErrorMessage(err) ?? errorMessage(err, 'Invalid or expired invite code');
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  /** A failed code request: why it can't be sent (+91 only, limits, pause), else the server's text. */
  const showCodeRequestFailure = (err: unknown, target: string) => {
    const refusal = smsCodeRefusal(err);
    sendLock.lockAfter(refusal, target);
    const message = refusal?.message ?? errorMessage(err, 'Could not send verification code');
    setError(message);
    showToast(message, 'error');
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock) return;
    setError(null);
    setLoading(true);
    try {
      if (!phone.trim()) {
        throw new Error('Please enter your phone number');
      }
      await IdentityApi.requestPhoneOtp(phone.trim());
      showToast('Verification code sent!', 'info');
      setStep('otp');
      setResendCooldown(60);
    } catch (err) {
      showCodeRequestFailure(err, phone.trim());
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || resendLoading || !phone.trim() || lock) return;
    setError(null);
    setResendLoading(true);
    try {
      await IdentityApi.requestPhoneOtp(phone.trim());
      setOtp('');
      setCodeRefused(null);
      setResendCooldown(60);
      showToast('New verification code sent!', 'info');
    } catch (err) {
      showCodeRequestFailure(err, phone.trim());
    } finally {
      setResendLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCodeRefused(null);
    setLoading(true);
    try {
      if (!otp.trim()) {
        throw new Error('Please enter the verification code');
      }
      if (!agreed) {
        throw new Error('Please agree to the Privacy Policy and Terms to continue.');
      }
      const response = await IdentityApi.registerPhone(
        phone.trim(),
        otp.trim(),
        inviteCode.trim(),
        // Name is collected during onboarding, so registration does not ask for it twice.
        undefined
      );
      const outcome = registrationOutcome(response);
      if (outcome.kind === 'unavailable') {
        // The number's account is being deleted: nothing more to do with this code (no time is shown).
        setError(accountUnavailableMessage());
        setOtp('');
        setStep('phone');
        return;
      }
      if (outcome.kind === 'existing') {
        // The number already has an account: sign in to it (no second code), then say welcome back.
        try {
          await getCognitoAuth().signInWithTicket(outcome.username, outcome.ticket);
        } catch (signInErr) {
          const restricted = signInRestriction(signInErr);
          if (restricted) {
            navigate('/login', { replace: true, state: restrictedLocationState(restricted) });
            return;
          }
          setError(signInRefusalMessage(signInErr) ?? EXISTING_ACCOUNT_COPY.signInFailed);
          setOfferSignIn('Sign in with your number');
          return;
        }
        const unfinished = await StateApi.getUserState(response.userId)
          .then((state) => String(state?.state) === 'ONBOARDING')
          .catch(() => false);
        setWelcome({ unfinished });
        setStep('welcome');
        return;
      }
      if (outcome.signIn) {
        // The new account came with a sign-in ticket: sign in to it now (no second code).
        try {
          await getCognitoAuth().signInWithTicket(outcome.signIn.username, outcome.signIn.ticket);
          showToast('Account created!', 'success');
          setAuthenticated(true);
          navigate('/auth/setup', { replace: true });
          return;
        } catch {
          // Fall through to signing in with a code.
        }
      }
      showToast('Account created! Please sign in to continue.', 'success');
      navigate('/login', { replace: true });
    } catch (err) {
      // A suspended or banned number (an account, or the ban ledger): the restricted screen, with the
      // appeal ticket RegisterPhone answered (lib/account-restricted.ts).
      const restricted = registrationRestriction(err);
      if (restricted) {
        navigate('/login', { replace: true, state: restrictedLocationState(restricted) });
        return;
      }
      const refusal = codeRefusalReason(errorCode(err));
      if (refusal) {
        // Stay on the code step: retype a mistyped code, or ask for a new one (no wait for the timer).
        const { message, retype } = codeRefusal(refusal);
        setError(message);
        showToast(message, 'error');
        if (retype) {
          setCodeRefused('retype');
        } else {
          setOtp('');
          setResendCooldown(0);
          setCodeRefused('resend');
        }
        return;
      }
      const refused = registrationRefusalReason(errorCode(err));
      if (refused && REGISTRATION_SIGN_IN_INSTEAD.has(refused)) {
        // A simultaneous registration of this number won (REGISTRATION_IN_PROGRESS): sign in to it.
        const message = REGISTRATION_REFUSAL_COPY[refused];
        setError(message);
        showToast(message, 'error');
        setOfferSignIn(REGISTRATION_SIGN_IN_LABEL);
        return;
      }
      if (refused) {
        // The code was accepted and is still valid: the same code can be sent again.
        const message = REGISTRATION_REFUSAL_COPY[refused];
        setError(message);
        showToast(message, 'error');
        setCodeRefused('retype');
        return;
      }
      const message = inviteErrorMessage(err) ?? errorMessage(err, 'Registration failed. Please try again.');
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  // Welcome back: the session already exists; entering the app is what's left.
  const handleContinueSignedIn = (e: React.FormEvent) => {
    e.preventDefault();
    setAuthenticated(true);
    navigate('/auth/setup', { replace: true });
  };

  const onSubmit =
    step === 'invite'
      ? handleValidateInvite
      : step === 'phone'
        ? handleRequestOtp
        : step === 'welcome'
          ? handleContinueSignedIn
          : handleRegister;

  const titles: Record<Step, string> = {
    invite: 'Redeem Invite',
    phone: 'Verify Phone',
    otp: 'Confirm Code',
    welcome: EXISTING_ACCOUNT_COPY.title,
  };
  const subtitles: Record<Step, string> = {
    invite: 'Your invite is your way into OneHook',
    phone: 'We\u2019ll text you a one-time code to verify your number',
    otp: 'Enter the code we sent to complete registration',
    welcome: welcome?.unfinished ? EXISTING_ACCOUNT_COPY.unfinished : EXISTING_ACCOUNT_COPY.setUp,
  };

  return (
    <div className="min-h-screen bg-bg flex flex-col">
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md"
        >
          <div className="text-center mb-8 sm:mb-12 space-y-4">
            {step === 'invite' && <h1 className="sr-only">Redeem your OneHook invite</h1>}
            {step !== 'invite' && (
              <h1 className="text-3xl sm:text-4xl font-serif italic uppercase tracking-tighter">
                {titles[step]}
              </h1>
            )}
            <p className="text-sm opacity-60 italic">{subtitles[step]}</p>
          </div>

          <form
            onSubmit={onSubmit}
            className="space-y-6 bg-white border border-border p-5 sm:p-10 shadow-sm"
          >
            {error && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                className="p-4 bg-red-50 border border-red-200 rounded flex items-center justify-center gap-3"
              >
                <AlertCircle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-red-700 text-center">{error}</p>
              </motion.div>
            )}

            {offerSignIn && step === 'otp' && (
              <button
                type="button"
                onClick={() => navigate('/login', { state: { identifier: phone.trim() } })}
                {...trackProps(UiElement.REDEEM_INVITE_LOGIN)}
                className="w-full py-3 px-4 border border-border text-xs font-bold uppercase tracking-[0.18em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors"
              >
                {offerSignIn}
              </button>
            )}

            {step === 'welcome' && (
              <p className="text-center text-sm opacity-70" data-testid="invite-kept">
                {EXISTING_ACCOUNT_COPY.inviteKept}
              </p>
            )}

            {step === 'invite' && (
              <div className="space-y-2">
                <label
                  htmlFor="inviteCode"
                  className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                >
                  Invite Code
                </label>
                <input
                  id="inviteCode"
                  type="text"
                  placeholder="e.g., OHK-1234-5678"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  disabled={loading}
                  className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed uppercase font-mono text-sm tracking-wider text-center"
                />
                <p className="text-xs opacity-40 italic text-center">
                  Your invite code comes from an existing member
                </p>
              </div>
            )}

            {step === 'phone' && (
              <PhoneNumberInput
                label="Phone Number"
                initialE164={phoneDraft.e164 || undefined}
                onChange={setPhoneDraft}
                disabled={loading}
                autoComplete="tel-national"
              />
            )}

            {step === 'phone' && phoneBound && (
              <p className="text-center text-xs opacity-70" data-testid="invite-phone-bound">
                {PHONE_BOUND_INVITE_NOTE}
              </p>
            )}

            {step === 'otp' && (
              <div className="space-y-2">
                <label
                  htmlFor="otp"
                  className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                >
                  Verification Code
                </label>
                <input
                  id="otp"
                  ref={otpRef}
                  type="text"
                  placeholder="000000"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  disabled={loading || resendLoading}
                  className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed text-center tracking-widest text-lg"
                />
                <p className="text-center text-xs opacity-40 italic">Sent to {phone}</p>
              </div>
            )}

            {step === 'otp' && (
              <label className="flex items-start gap-3 text-xs opacity-70 leading-relaxed">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  disabled={loading || resendLoading}
                  className="mt-0.5 h-4 w-4 accent-accent shrink-0"
                />
                <span>
                  I agree to OneHook&rsquo;s{' '}
                  <a
                    href="/privacy"
                    target="_blank"
                    rel="noreferrer"
                    {...trackProps(UiElement.LANDING_POLICY_LINK)}
                    className="underline underline-offset-2 hover:opacity-100"
                  >
                    Privacy Policy
                  </a>{' '}
                  and{' '}
                  <a
                    href="/terms"
                    target="_blank"
                    rel="noreferrer"
                    {...trackProps(UiElement.LANDING_POLICY_LINK)}
                    className="underline underline-offset-2 hover:opacity-100"
                  >
                    Terms
                  </a>
                  .
                </span>
              </label>
            )}

            <button
              type="submit"
              disabled={
                loading ||
                resendLoading ||
                (step === 'invite' && !inviteCode.trim()) ||
                (step === 'phone' && (!phone.trim() || Boolean(lock))) ||
                (step === 'otp' && (!otp.trim() || !agreed))
              }
              {...trackProps(UiElement.REDEEM_INVITE_SUBMIT, {
                value:
                  step === 'invite'
                    ? 'validate_invite'
                    : step === 'phone'
                      ? 'send_otp'
                      : step === 'welcome'
                        ? 'verify_sign_in_otp'
                        : 'create_account',
              })}
              className="w-full py-3.5 sm:py-4 px-4 bg-accent text-white text-xs font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <Loader className="w-4 h-4 animate-spin" />
                  <span>
                    {step === 'invite'
                      ? 'Verifying...'
                      : step === 'phone'
                        ? 'Sending...'
                        : step === 'welcome'
                          ? 'Opening...'
                          : 'Creating Account...'}
                  </span>
                </>
              ) : (
                <span>
                  {step === 'invite'
                    ? 'Redeem Invite'
                    : step === 'phone'
                      ? lock
                        ? lockedLabel('Send code', lock)
                        : 'Send Code'
                      : step === 'welcome'
                        ? 'Continue'
                        : 'Create Account'}
                </span>
              )}
            </button>

            {step === 'otp' && (
              <button
                type="button"
                ref={resendRef}
                onClick={handleResendOtp}
                disabled={loading || resendLoading || resendCooldown > 0 || Boolean(lock)}
                {...trackProps(UiElement.REDEEM_INVITE_RESEND_CODE)}
                className={
                  codeRefused === 'resend'
                    ? 'w-full py-3 px-4 border border-accent text-accent text-xs font-bold uppercase tracking-[0.18em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2'
                    : 'w-full text-center text-[11px] font-bold uppercase tracking-[0.18em] sm:tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2'
                }
              >
                {resendLoading ? (
                  <>
                    <Loader className="w-3 h-3 animate-spin" />
                    <span>Sending new code...</span>
                  </>
                ) : lock ? (
                  <span>{lockedLabel('Resend code', lock)}</span>
                ) : resendCooldown > 0 ? (
                  <span>Resend code in {resendCooldown}s</span>
                ) : (
                  <span>Resend verification code</span>
                )}
              </button>
            )}

            {(step === 'phone' || step === 'otp') && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setCodeRefused(null);
                  setOtp('');
                  setResendCooldown(0);
                  setStep(step === 'otp' ? 'phone' : 'invite');
                }}
                disabled={loading || resendLoading}
                {...trackProps(UiElement.REDEEM_INVITE_BACK)}
                className="w-full py-3 border border-border text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-bg transition-colors disabled:opacity-50"
              >
                Back
              </button>
            )}
          </form>

          <div className="mt-8 space-y-6">
            {step !== 'welcome' && (
              <button
                type="button"
                onClick={() => navigate('/login')}
                {...trackProps(UiElement.REDEEM_INVITE_LOGIN)}
                className="w-full py-3 px-4 border border-border bg-white text-xs font-bold uppercase tracking-[0.18em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors"
              >
                Already a member? Sign in
              </button>
            )}
            <p className="text-center text-xs opacity-40 italic">
              OneHook is invite-only. Need an invite? Reach out on any of our channels and
              we&rsquo;ll help.
            </p>

            <div className="flex flex-wrap items-center justify-center gap-5 opacity-50">
              {SOCIALS.map(({ label, href, Icon }) => (
                <a
                  key={label}
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`OneHook on ${label}`}
                  {...trackProps(UiElement.LANDING_SOCIAL_LINK, {
                    value: ['instagram', 'facebook', 'x', 'youtube', 'linkedin', 'tiktok', 'threads'].includes(label.toLowerCase())
                      ? label.toLowerCase()
                      : 'other',
                  })}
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
