import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { AlertCircle, Fingerprint, Loader } from 'lucide-react';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { useToast } from '../common/Toast';
import { AppleIcon, GoogleIcon } from '../common/BrandIcons';
import { PhoneNumberInput } from '../common/PhoneNumberInput';
import { SiteHeader } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { Seo } from '../common/Seo';
import { ROUTE_SEO } from '../../config/seo-routes';
import { SOCIALS } from '../common/socials';
import { useAppStore } from '../../store/app-store';
import { normalizeUsername, passwordError, PASSWORD_RULES_COPY } from '../../lib/account-setup';
import { UiElement, trackProps, trackScreenView, Screen } from '../../lib/analytics/analytics';
import { isLocalDevHost } from '../../lib/local-dev';
import { LocalUnavailableButton } from '../common/LocalUnavailableButton';

/**
 * Sign in with a phone number, an email or a username. Phone and email support a one-time-code (OTP)
 * flow, and users who have set a password can toggle to password sign-in; a username signs in with a
 * password only (it is a Cognito sign-in alias, `preferred_username`, with nowhere to send a code).
 * All of this is handled directly by Cognito's USER_AUTH flow (no backend call); only social sign-in
 * uses the federated redirect.
 */
type IdentifierMode = 'phone' | 'email' | 'username';

const IDENTIFIER_MODES: readonly { mode: IdentifierMode; label: string }[] = [
  { mode: 'phone', label: 'Phone' },
  { mode: 'email', label: 'Email' },
  { mode: 'username', label: 'Username' },
];

export function Login() {
  // Sign in with Apple and passkeys can't run on localhost (lib/local-dev.ts).
  const localDev = isLocalDevHost();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const setAuthenticated = useAppStore((state) => state.setAuthenticated);

  const [identifier, setIdentifier] = useState('');
  /**
   * Phone and email are kept as separate modes rather than one "phone or email" box. That box left a
   * global audience guessing whether to type a country code; a dedicated phone mode owns a country
   * selector and per-country length instead.
   */
  const [identifierMode, setIdentifierMode] = useState<IdentifierMode>('phone');
  const [phone, setPhone] = useState<{ e164: string; isValid: boolean }>({ e164: '', isValid: false });
  const [phoneTouched, setPhoneTouched] = useState(false);
  /**
   * The identifier actually submitted, kept because later steps (resend, verify, password reset) must
   * reuse the exact value Cognito was given — in phone mode that is a normalised E.164 string that
   * exists in neither input box.
   */
  const [submittedIdentifier, setSubmittedIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordChosen, setPasswordChosen] = useState(false);
  // A username has no OTP: username mode always signs in with a password.
  const usePassword = passwordChosen || identifierMode === 'username';
  const [step, setStep] = useState<'IDENTIFIER' | 'OTP' | 'SET_PASSWORD'>('IDENTIFIER');
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Where Cognito sends codes. A username itself receives nothing; the code goes to the account's
  // phone or email.
  const identifierLabel =
    identifierMode === 'phone' ? 'phone' : identifierMode === 'email' ? 'email' : 'phone or email';

  // Analytics: the login screen was shown (one screen_view on mount).
  useEffect(() => {
    trackScreenView(Screen.LOGIN);
  }, []);

  /**
   * The Cognito username for the active mode: a normalised E.164 number, the typed email, or the typed
   * username trimmed and lower-cased (aliases match case-sensitively and usernames are stored lower
   * case). Returns null when the input is incomplete, having already surfaced the reason in place.
   */
  const resolveIdentifier = (): string | null => {
    if (identifierMode === 'phone') {
      if (!phone.isValid) {
        setPhoneTouched(true);
        setError('Check your phone number and try again.');
        return null;
      }
      return phone.e164;
    }
    if (identifierMode === 'username') {
      const username = normalizeUsername(identifier);
      if (!username) {
        setError('Please enter your username');
        return null;
      }
      return username;
    }
    const trimmed = identifier.trim();
    if (!trimmed) {
      setError('Please enter your email address');
      return null;
    }
    return trimmed;
  };

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const isSignedInStep = (res: { isSignedIn?: boolean; nextStep?: { signInStep?: string } }) =>
    res?.isSignedIn || res?.nextStep?.signInStep === 'DONE';

  const needsCodeStep = (res: { nextStep?: { signInStep?: string } }) =>
    typeof res?.nextStep?.signInStep === 'string' &&
    res.nextStep.signInStep.startsWith('CONFIRM_SIGN_IN_WITH');

  const handleIdentifierSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const submitted = resolveIdentifier();
      if (!submitted) {
        setLoading(false);
        return;
      }
      setSubmittedIdentifier(submitted);

      const cognitoAuth = getCognitoAuth();

      if (usePassword) {
        if (!password.trim()) {
          throw new Error('Please enter your password');
        }
        const response = await cognitoAuth.loginWithPassword(submitted, password);
        if (isSignedInStep(response)) {
          setAuthenticated(true);
          navigate('/auth/setup', { replace: true });
        } else if (needsCodeStep(response)) {
          // e.g. an additional MFA/OTP challenge.
          setStep('OTP');
          setResendCooldown(60);
          showToast('Enter the verification code to continue.', 'info');
        } else {
          setAuthenticated(true);
          navigate('/auth/setup', { replace: true });
        }
        return;
      }

      // One-time-code flow (phone or email).
      const response = await cognitoAuth.requestOtp(submitted);
      if (isSignedInStep(response)) {
        setAuthenticated(true);
        navigate('/auth/setup', { replace: true });
      } else {
        setStep('OTP');
        setResendCooldown(60);
        showToast(`Verification code sent to your ${identifierLabel}!`, 'info');
      }
    } catch (err: any) {
      console.error('Login error details:', err, JSON.stringify(err));
      // Map Cognito errors to user-friendly messages
      let message = err instanceof Error ? err.message : 'Sign in failed. Please try again.';

      // Specifically handle UserNotFoundException if needed
      if (
        err.name === 'UserNotFoundException' ||
        (err.message && err.message.includes('User does not exist'))
      ) {
        message = 'Account not found. Please check your details or sign up.';
      }
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      if (!code.trim()) {
        throw new Error('Please enter the verification code');
      }
      const cognitoAuth = getCognitoAuth();
      const response = await cognitoAuth.confirmLogin(code);
      if (isSignedInStep(response)) {
        setAuthenticated(true);
        navigate('/auth/setup', { replace: true });
      } else {
        throw new Error('Invalid verification code. Please try again.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Verification failed. Please try again.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    setError(null);
    const target = resolveIdentifier();
    if (!target) return;
    setSubmittedIdentifier(target);
    setLoading(true);
    try {
      await getCognitoAuth().requestPasswordReset(target);
      setStep('SET_PASSWORD');
      showToast(`Verification code sent to your ${identifierLabel}.`, 'info');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not send verification code.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (!code.trim()) throw new Error('Please enter the verification code');
      // Same rule as the user pool (12+ characters with a symbol), so a password the form accepts
      // is never rejected by Cognito afterwards.
      const invalid = passwordError(password, confirmPassword);
      if (invalid) throw new Error(invalid);
      setLoading(true);
      await getCognitoAuth().confirmPasswordSet(submittedIdentifier, code.trim(), password);
      showToast('Password set. Sign in with your new password.', 'success');
      setPasswordChosen(true);
      setStep('IDENTIFIER');
      setCode('');
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not set password.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await getCognitoAuth().signInWithGoogle();
      setAuthenticated(true);
      navigate('/auth/setup', { replace: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Google sign-in failed.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAppleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await getCognitoAuth().federatedSignInApple();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Apple sign-in failed.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeySignIn = async () => {
    setError(null);
    const target = resolveIdentifier();
    if (!target) {
      showToast(
        'Enter the phone number, email, or username tied to your account first, then use Passkey.',
        'info'
      );
      return;
    }
    setSubmittedIdentifier(target);
    setLoading(true);
    try {
      const response = await getCognitoAuth().loginWithPasskey(target);
      if (isSignedInStep(response)) {
        setAuthenticated(true);
        navigate('/auth/setup', { replace: true });
      } else {
        throw new Error(
          'This account cannot sign in with a passkey yet. Enroll a passkey from Settings first, or use another sign-in method.'
        );
      }
    } catch (err: any) {
      if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
        return;
      }
      const message = err instanceof Error ? err.message : 'Passkey sign-in failed.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || resendLoading || !submittedIdentifier) return;
    setError(null);
    setResendLoading(true);
    try {
      const cognitoAuth = getCognitoAuth();
      await cognitoAuth.requestOtp(submittedIdentifier);
      setCode('');
      setResendCooldown(60);
      showToast(`Verification code sent to your ${identifierLabel}!`, 'info');
    } catch (err: any) {
      console.error('Resend OTP error details:', err, JSON.stringify(err));
      const message =
        err instanceof Error ? err.message : 'Failed to resend verification code. Please try again.';
      setError(message);
      showToast(message, 'error');
    } finally {
      setResendLoading(false);
    }
  };

  const resetToIdentifier = async () => {
    try {
      await getCognitoAuth().logout();
    } catch {
      // Ignore if not logged in or during partial auth
    }
    setStep('IDENTIFIER');
    setIdentifier('');
    setSubmittedIdentifier('');
    setPhoneTouched(false);
    setPassword('');
    setCode('');
    setConfirmPassword('');
    setError(null);
    setResendCooldown(0);
  };

  return (
    <div className="min-h-screen bg-bg flex flex-col">
      <Seo {...ROUTE_SEO['/login']} path="/login" />
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center p-8">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md"
        >
          <div className="text-center mb-12 space-y-4">
            {/* The first step has no visible heading by design; this names the page for screen
                readers and search engines without changing the layout. */}
            {step === 'IDENTIFIER' && <h1 className="sr-only">Sign in to OneHook</h1>}
            {step !== 'IDENTIFIER' && (
              <h1 className="text-4xl font-serif italic uppercase tracking-tighter">
                {step === 'SET_PASSWORD' ? 'Set a Password' : 'Verify It\u2019s You'}
              </h1>
            )}
            <p className="text-sm opacity-60 italic">
              {step === 'IDENTIFIER'
                ? 'Sign in with your phone number, email or username'
                : step === 'SET_PASSWORD'
                  ? `Enter the code sent to your ${identifierLabel}, then choose a password`
                  : `Enter the code sent to your ${identifierLabel}`}
            </p>
          </div>

          <form
            onSubmit={
              step === 'IDENTIFIER'
                ? handleIdentifierSubmit
                : step === 'OTP'
                  ? handleCodeSubmit
                  : handleSetPassword
            }
            className="space-y-6 bg-white border border-border p-10 shadow-sm"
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

            {step === 'IDENTIFIER' ? (
              <>
                {identifierMode === 'phone' ? (
                  <PhoneNumberInput
                    label="Phone number"
                    onChange={setPhone}
                    disabled={loading}
                    showError={phoneTouched}
                    onEnter={() => void handleIdentifierSubmit(new Event('submit') as unknown as React.FormEvent)}
                    autoFocus
                  />
                ) : identifierMode === 'username' ? (
                  <div className="space-y-2">
                    <label
                      htmlFor="identifier"
                      className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                    >
                      Username
                    </label>
                    <input
                      id="identifier"
                      type="text"
                      autoComplete="username webauthn"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="yourusername"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value.toLowerCase())}
                      disabled={loading}
                      className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label
                      htmlFor="identifier"
                      className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                    >
                      Email
                    </label>
                    <input
                      id="identifier"
                      type="email"
                      inputMode="email"
                      autoComplete="username webauthn"
                      placeholder="you@example.com"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      disabled={loading}
                      className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                    />
                  </div>
                )}

                <div className="flex items-center justify-center gap-2" role="group" aria-label="Sign in with">
                  {IDENTIFIER_MODES.map(({ mode, label }) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        // Email and username share the text box; don't carry one into the other.
                        if (mode !== 'phone' && identifierMode !== 'phone') setIdentifier('');
                        setIdentifierMode(mode);
                        setError(null);
                      }}
                      disabled={identifierMode === mode}
                      aria-pressed={identifierMode === mode}
                      {...trackProps(UiElement.LOGIN_IDENTIFIER_MODE, { value: mode })}
                      className={`px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.2em] rounded border transition-opacity ${
                        identifierMode === mode
                          ? 'border-accent text-accent'
                          : 'border-transparent opacity-50 hover:opacity-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {usePassword && (
                  <div className="space-y-2">
                    <label
                      htmlFor="password"
                      className="block text-xs font-bold uppercase tracking-widest opacity-60"
                    >
                      Password
                    </label>
                    <input
                      id="password"
                      type="password"
                      autoComplete="current-password"
                      placeholder="\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={loading}
                      className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={
                    loading ||
                    (identifierMode === 'phone' ? !phone.isValid : !identifier.trim()) ||
                    (usePassword && !password.trim())
                  }
                  {...trackProps(UiElement.LOGIN_SUBMIT, { value: usePassword ? 'password' : 'request_otp' })}
                  className="w-full py-4 bg-accent text-white text-xs font-black uppercase tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <Loader className="w-4 h-4 animate-spin" />
                      <span>{usePassword ? 'Signing in...' : 'Sending...'}</span>
                    </>
                  ) : (
                    <span>{usePassword ? 'Sign In' : 'Send Code'}</span>
                  )}
                </button>

                {/* Toggle: OTP <-> password (a username signs in with a password only) */}
                {identifierMode !== 'username' && (
                  <button
                    type="button"
                    onClick={() => {
                      setPasswordChosen((prev) => !prev);
                      setError(null);
                    }}
                    {...trackProps(UiElement.LOGIN_PASSWORD_MODE, { value: usePassword ? 'otp' : 'password' })}
                    className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity"
                  >
                    {usePassword ? 'Use a one-time code instead' : 'Sign in with password instead'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleForgotPassword}
                  disabled={loading}
                  {...trackProps(UiElement.LOGIN_FORGOT_PASSWORD)}
                  className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity"
                >
                  Forgot your password, or need to set one?
                </button>

                <div className="flex items-center gap-4">
                  <div className="flex-1 border-t border-border" />
                  <span className="text-xs opacity-30 font-mono">OR</span>
                  <div className="flex-1 border-t border-border" />
                </div>

                <button
                  type="button"
                  onClick={() => navigate('/redeem')}
                  {...trackProps(UiElement.LOGIN_REDEEM_INVITE)}
                  className="w-full py-3 border border-border text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-bg transition-colors"
                >
                  Redeem Invite Code
                </button>

                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading}
                  {...trackProps(UiElement.LOGIN_GOOGLE)}
                  className="w-full py-3 border border-blue-500 text-blue-500 text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-blue-50 transition-colors flex items-center justify-center gap-2"
                >
                  <GoogleIcon className="w-4 h-4" /> Sign in with Google
                </button>

                {localDev ? (
                  <LocalUnavailableButton
                    feature="apple"
                    className="w-full py-3 border border-black text-black text-xs font-bold uppercase tracking-[0.3em] rounded flex items-center justify-center gap-2"
                  >
                    <AppleIcon className="w-4 h-4" /> Sign in with Apple
                  </LocalUnavailableButton>
                ) : (
                  <button
                    type="button"
                    onClick={handleAppleSignIn}
                    disabled={loading}
                    {...trackProps(UiElement.LOGIN_APPLE)}
                    className="w-full py-3 border border-black text-black text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-gray-100 transition-colors flex items-center justify-center gap-2"
                  >
                    <AppleIcon className="w-4 h-4" /> Sign in with Apple
                  </button>
                )}

                {localDev ? (
                  <LocalUnavailableButton
                    feature="passkey"
                    className="w-full py-3 border border-border text-text text-xs font-bold uppercase tracking-[0.3em] rounded flex items-center justify-center gap-2"
                  >
                    <Fingerprint className="w-4 h-4 text-accent" /> Use a Passkey
                  </LocalUnavailableButton>
                ) : (
                  /* TODO(telemetry-parity): promote login.passkey to include "web" in telemetry catalog */
                  <button
                    type="button"
                    onClick={handlePasskeySignIn}
                    disabled={loading}
                    data-track-exempt="disabled: pending telemetry web parity enablement for login.passkey"
                    className="w-full py-3 border border-border text-text text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-surface-hover transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    <Fingerprint className="w-4 h-4 text-accent" /> Use a Passkey
                  </button>
                )}
              </>
            ) : step === 'OTP' ? (
              <>
                <div className="space-y-2">
                  <label
                    htmlFor="code"
                    className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                  >
                    Verification Code
                  </label>
                  <input
                    id="code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={loading || resendLoading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-center tracking-widest text-lg"
                  />
                  {submittedIdentifier && (
                    <p className="text-center text-xs opacity-40 italic">
                      Sent to {submittedIdentifier}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={loading || resendLoading || !code.trim()}
                  {...trackProps(UiElement.LOGIN_SUBMIT, { value: 'verify_otp' })}
                  className="w-full py-4 bg-accent text-white text-xs font-black uppercase tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <Loader className="w-4 h-4 animate-spin" />
                      <span>Verifying...</span>
                    </>
                  ) : (
                    <span>Verify</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={loading || resendLoading || resendCooldown > 0}
                  {...trackProps(UiElement.LOGIN_RESEND_CODE)}
                  className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {resendLoading ? (
                    <>
                      <Loader className="w-3 h-3 animate-spin" />
                      <span>Sending new code...</span>
                    </>
                  ) : resendCooldown > 0 ? (
                    <span>Resend code in {resendCooldown}s</span>
                  ) : (
                    <span>Resend verification code</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={resetToIdentifier}
                  disabled={loading || resendLoading}
                  {...trackProps(UiElement.LOGIN_CLOSE)}
                  className="w-full py-3 border border-border text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-bg transition-colors disabled:opacity-50"
                >
                  Use a different account
                </button>
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <label
                    htmlFor="reset-code"
                    className="block text-xs font-bold uppercase tracking-widest opacity-60"
                  >
                    Verification Code
                  </label>
                  <input
                    id="reset-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    disabled={loading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-center tracking-widest text-lg"
                  />
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="new-password"
                    className="block text-xs font-bold uppercase tracking-widest opacity-60"
                  >
                    New Password
                  </label>
                  <input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    placeholder={PASSWORD_RULES_COPY}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                  />
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="confirm-password"
                    className="block text-xs font-bold uppercase tracking-widest opacity-60"
                  >
                    Confirm Password
                  </label>
                  <input
                    id="confirm-password"
                    type="password"
                    autoComplete="new-password"
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    disabled={loading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading || !code.trim() || !password.trim() || !confirmPassword.trim()}
                  {...trackProps(UiElement.LOGIN_SUBMIT, { value: 'reset_password' })}
                  className="w-full py-4 bg-accent text-white text-xs font-black uppercase tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <Loader className="w-4 h-4 animate-spin" />
                      <span>Setting...</span>
                    </>
                  ) : (
                    <span>Set Password</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={resetToIdentifier}
                  {...trackProps(UiElement.LOGIN_CLOSE)}
                  className="w-full py-3 border border-border text-xs font-bold uppercase tracking-[0.3em] rounded hover:bg-bg transition-colors"
                >
                  Back to sign in
                </button>
              </>
            )}
          </form>

          <div className="mt-8 space-y-4">
            <p className="text-center text-xs opacity-40 italic">
              OneHook is invite-only. New here? Reach out on any of our channels and we&rsquo;ll
              help you get started.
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
