import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { Mail, ShieldCheck, Loader, ArrowRight, Fingerprint } from 'lucide-react';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { IdentityApi } from '../../api/identity';
import { errorCode, errorMessage } from '../../lib/api-errors';
import { codeRefusal, codeRefusalReason } from '../../lib/registration-code';
import { emailCodeBlockedMessage } from '../../lib/sms-code-request';
import { useToast } from '../common/Toast';
import { useAppStore } from '../../store/app-store';
import { UiElement, trackProps, trackUi } from '../../lib/analytics/analytics';
import { isLocalDevHost } from '../../lib/local-dev';
import { LocalUnavailableButton } from '../common/LocalUnavailableButton';
import { RECOVERY_COPY, recoveryDepsFor, setUpRestorePasskey } from '../../lib/account-recovery';
import { usePasskeyStorePrompt } from '../profile/PasskeyStorePrompt';

type SetupStep = 'CHECKING' | 'EMAIL_PROMPT' | 'EMAIL_VERIFY' | 'WEBAUTHN_SETUP';

/**
 * The email step links the address through Identity (RequestEmailOtp, then LinkEmail), the same calls
 * as Profile > Account settings. The app client may not write Cognito attributes itself; Identity
 * verifies the code and sets the Cognito email server-side. An account that already has an email in
 * Identity goes straight to the passkey step (the Cognito token's email claim can lag a link).
 */

export function AuthSetupWizard() {
  // Passkeys can't be created on localhost (lib/local-dev.ts).
  const localDev = isLocalDevHost();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { setAuthenticated } = useAppStore();

  const [step, setStep] = useState<SetupStep>('CHECKING');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passkeyStorePrompt = usePasskeyStorePrompt();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let linked = false;
      try {
        const sub = (await getCognitoAuth().getCurrentUser())?.sub;
        if (sub) linked = Boolean((await IdentityApi.getUser(sub))?.email);
      } catch {
        // Unknown: offer the email step; Identity rejects re-linking the same address.
      }
      if (!cancelled)
        setStep((current) =>
          current === 'CHECKING' ? (linked ? 'WEBAUTHN_SETUP' : 'EMAIL_PROMPT') : current
        );
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSkipToWebAuthn = () => {
    setStep('WEBAUTHN_SETUP');
    setError(null);
  };

  const handleSkipToApp = () => {
    setAuthenticated(true);
    navigate('/app', { replace: true });
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;

    setLoading(true);
    setError(null);

    try {
      await IdentityApi.requestEmailOtp(email.trim());
      trackUi(UiElement.LOGIN_PASSKEY_SETUP, { value: 'email_submit' });
      setStep('EMAIL_VERIFY');
      showToast('Verification code sent to email', 'info');
    } catch (err) {
      const msg = emailCodeBlockedMessage(err) ?? errorMessage(err, 'Could not send verification code.');
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;

    setLoading(true);
    setError(null);

    try {
      await IdentityApi.linkEmail(email.trim(), code.trim());
      trackUi(UiElement.LOGIN_PASSKEY_SETUP, { value: 'code_submit' });
      showToast('Email verified successfully!', 'success');
      setStep('WEBAUTHN_SETUP');
    } catch (err) {
      const reason = codeRefusalReason(errorCode(err));
      const msg = reason ? codeRefusal(reason).message : errorMessage(err, 'Invalid code.');
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleWebAuthnSetup = async () => {
    setLoading(true);
    setError(null);

    try {
      // The same flow as Profile > Passkeys: create (or reuse) a passkey, then store the history key in it
      // so it restores messages on the member's other devices.
      const userId = (await getCognitoAuth().getCurrentUser())?.sub;
      const result = userId
        ? await setUpRestorePasskey(recoveryDepsFor(userId, passkeyStorePrompt), 'add')
        : ({ kind: 'error', message: RECOVERY_COPY.failed } as const);
      if (result.kind === 'protected') {
        showToast('Passkey saved. It restores your messages on your other devices.', 'success');
        handleSkipToApp();
      } else if (result.kind === 'cancelled') {
        setError(RECOVERY_COPY.cancelled);
      } else if (result.kind === 'unsupported') {
        setError(RECOVERY_COPY.unsupported);
      } else if (result.kind === 'signs-in-only' || result.kind === 'not-stored') {
        // The passkey signs in; restoring can be finished later from Profile > Account recovery.
        showToast(
          result.kind === 'signs-in-only' ? RECOVERY_COPY.signsInOnly : RECOVERY_COPY.notStored,
          'info'
        );
        handleSkipToApp();
      } else {
        setError(result.message);
      }
    } catch (err) {
      const msg = errorMessage(err, 'Failed to register passkey.');
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-dvh bg-bg flex items-center justify-center p-4 sm:p-8">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md bg-white border border-border p-6 sm:p-10 shadow-sm relative overflow-hidden"
      >
        <AnimatePresence mode="wait">
          {step === 'CHECKING' && (
            <motion.div key="checking" className="flex justify-center py-16" aria-busy="true">
              <Loader className="w-6 h-6 animate-spin text-accent" aria-label="Loading" />
            </motion.div>
          )}

          {step === 'EMAIL_PROMPT' && (
            <motion.div
              key="email-prompt"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="space-y-8"
            >
              <div className="text-center space-y-4">
                <div className="w-16 h-16 bg-accent/10 rounded-full flex items-center justify-center border border-accent/20 mx-auto">
                  <Mail className="w-8 h-8 text-accent" />
                </div>
                <h2 className="text-2xl sm:text-3xl font-serif italic uppercase tracking-tighter">
                  Keep Your Account Safe
                </h2>
                <p className="text-xs opacity-60 leading-relaxed italic">
                  Add an email so you can get back into your account if you ever lose access to your
                  phone.
                </p>
              </div>

              {error && <div className="text-xs text-red-600 text-center">{error}</div>}

              <form onSubmit={handleEmailSubmit} className="space-y-4">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold uppercase tracking-widest opacity-60">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    disabled={loading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent text-sm"
                  />
                </div>

                <div className="flex gap-3 sm:gap-4 pt-4">
                  <button
                    type="button"
                    onClick={handleSkipToWebAuthn}
                    disabled={loading}
                    {...trackProps(UiElement.LOGIN_PASSKEY_SETUP, { value: 'skip_to_passkey' })}
                    className="flex-1 py-3.5 sm:py-4 px-3 border border-border text-[10px] font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] hover:bg-bg transition-colors"
                  >
                    Skip
                  </button>
                  <button
                    type="submit"
                    disabled={loading || !email.trim()}
                    className="flex-1 py-3.5 sm:py-4 px-3 bg-accent text-white text-[10px] font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] hover:opacity-90 flex items-center justify-center gap-2"
                  >
                    {loading ? <Loader className="w-4 h-4 animate-spin" /> : 'Continue'}
                  </button>
                </div>
              </form>
            </motion.div>
          )}

          {step === 'EMAIL_VERIFY' && (
            <motion.div
              key="email-verify"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="space-y-8"
            >
              <div className="text-center space-y-4">
                <div className="w-16 h-16 bg-accent/10 rounded-full flex items-center justify-center border border-accent/20 mx-auto">
                  <ShieldCheck className="w-8 h-8 text-accent" />
                </div>
                <h2 className="text-2xl sm:text-3xl font-serif italic uppercase tracking-tighter">
                  Verify Your Email
                </h2>
                <p className="text-xs opacity-60 leading-relaxed italic">
                  We sent a verification code to {email}.
                </p>
              </div>

              {error && <div className="text-xs text-red-600 text-center">{error}</div>}

              <form onSubmit={handleCodeSubmit} className="space-y-4">
                <div className="space-y-2">
                  <label className="block text-[10px] font-bold uppercase tracking-widest opacity-60">
                    Verification Code
                  </label>
                  <input
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="000000"
                    disabled={loading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent text-center tracking-widest text-lg"
                  />
                </div>

                <div className="flex gap-3 sm:gap-4 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('EMAIL_PROMPT');
                      setError(null);
                    }}
                    disabled={loading}
                    {...trackProps(UiElement.LOGIN_PASSKEY_SETUP, { value: 'change_email' })}
                    className="flex-1 py-3.5 sm:py-4 px-3 border border-border text-[10px] font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] hover:bg-bg transition-colors"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={loading || !code.trim()}
                    className="flex-1 py-3.5 sm:py-4 px-3 bg-accent text-white text-[10px] font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] hover:opacity-90 flex items-center justify-center gap-2"
                  >
                    {loading ? <Loader className="w-4 h-4 animate-spin" /> : 'Verify'}
                  </button>
                </div>
              </form>
            </motion.div>
          )}

          {step === 'WEBAUTHN_SETUP' && (
            <motion.div
              key="webauthn"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="space-y-8"
            >
              <div className="text-center space-y-4">
                <div className="w-16 h-16 bg-accent/10 rounded-full flex items-center justify-center border border-accent/20 mx-auto">
                  <Fingerprint className="w-8 h-8 text-accent" />
                </div>
                <h2 className="text-2xl sm:text-3xl font-serif italic uppercase tracking-tighter">
                  Fast Sign-In
                </h2>
                <p className="text-xs opacity-60 leading-relaxed italic">
                  Create a passkey with Touch ID, Face ID, or Windows Hello to sign in quickly next
                  time.
                </p>
              </div>

              {error && <div className="text-xs text-red-600 text-center">{error}</div>}

              <div className="flex flex-col gap-4 pt-4">
                {localDev ? (
                  <LocalUnavailableButton
                    feature="passkey"
                    className="w-full py-4 bg-accent text-white text-[10px] font-black uppercase tracking-[0.3em] flex items-center justify-center gap-2 rounded"
                  >
                    Create Passkey
                  </LocalUnavailableButton>
                ) : (
                  <button
                    type="button"
                    onClick={handleWebAuthnSetup}
                    disabled={loading}
                    {...trackProps(UiElement.LOGIN_PASSKEY_SETUP, { value: 'passkey_create' })}
                    className="w-full py-4 bg-accent text-white text-[10px] font-black uppercase tracking-[0.3em] hover:opacity-90 flex items-center justify-center gap-2 rounded shadow-xl shadow-accent/10"
                  >
                    {loading ? <Loader className="w-4 h-4 animate-spin" /> : 'Create Passkey'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSkipToApp}
                  disabled={loading}
                  {...trackProps(UiElement.LOGIN_PASSKEY_SETUP, { value: 'skip_to_app' })}
                  className="w-full py-4 border border-transparent text-[10px] font-bold uppercase tracking-[0.3em] hover:bg-bg transition-colors flex items-center justify-center gap-2 opacity-50 hover:opacity-100"
                >
                  Skip for now <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {passkeyStorePrompt.element}
      </motion.div>
    </div>
  );
}
