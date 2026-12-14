import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mail,
  Phone,
  Loader,
  Apple,
  Chrome,
  Settings,
  Trash2,
  AlertTriangle,
  History,
} from 'lucide-react';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { IdentityApi } from '../../api/identity';
import { ProfileApi } from '../../api/profile';
import { useAppStore } from '../../store/app-store';
import { useToast } from '../common/Toast';
import { PhoneNumberInput } from '../common/PhoneNumberInput';
import { ModalDialog } from '../common/ModalDialog';
import { linkGoogleAccount } from '../../lib/social-link';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';
import { useGuardedAction } from '../../hooks/use-guarded-action';
import { useSendLock } from '../../hooks/use-send-lock';
import { errorMessage } from '../../lib/api-errors';
import { emailCodeBlockedMessage, lockedLabel, smsCodeRefusal } from '../../lib/sms-code-request';
import {
  LINKED_PLACEHOLDER,
  reconcileSocial,
  socialFromUser,
  type SocialExpectations,
  type SocialState,
} from '../../lib/account-connections';
import { notifyAccountChanged } from '../../lib/account-events';
import { PasskeysSection } from './PasskeysSection';
import { forgetRememberedAccount } from '../../lib/remembered-accounts';
import { accountPasskeyUserHandle, forgetDeletedAccountCredentials } from '../../lib/deleted-account-cleanup';
import { clearAccountDeletionRequestedHere, markAccountDeletionRequestedHere } from '../../lib/session-ended';
import { StartOverDialog } from './StartOverDialog';

export function AccountSettingsCard() {
  const { showToast } = useToast();
  const { currentUser } = useAppStore();
  // One in-flight action per control; a second click while it runs is ignored (see useGuardedAction).
  const { run, isBusy } = useGuardedAction();
  
  const [email, setEmail] = useState('');
  const [currentEmail, setCurrentEmail] = useState<string | null>(null);
  
  const [emailStep, setEmailStep] = useState<'input' | 'verify'>('input');
  // One email per account: "Change" opens the same verify flow, and the new email replaces the
  // current one only once it is verified.
  const [emailEditing, setEmailEditing] = useState(false);
  const [emailOtp, setEmailOtp] = useState('');

  const [currentPhone, setCurrentPhone] = useState<string | null>(null);
  /** The account's username (identity user), so deletion can forget it as a saved identifier. */
  const usernameRef = useRef<string | null>(null);
  const [phoneEditing, setPhoneEditing] = useState(false);
  const [phoneStep, setPhoneStep] = useState<'input' | 'verify'>('input');
  const [phoneDraft, setPhoneDraft] = useState<{ e164: string; isValid: boolean }>({
    e164: '',
    isValid: false,
  });
  const [phoneOtp, setPhoneOtp] = useState('');
  /** Why the last code request for the new number failed, shown under the field. */
  const [phoneRequestError, setPhoneRequestError] = useState<string | null>(null);
  /** "Send code" stays disabled until a refused request's `retryAt` (lib/sms-code-request.ts). */
  const phoneSendLock = useSendLock();
  const phoneLock = phoneDraft.isValid ? phoneSendLock.lockFor(phoneDraft.e164) : null;
  const phoneOtpAbortRef = useRef<AbortController | null>(null);
  const phoneOtpFormRef = useRef<HTMLFormElement | null>(null);

  const [socialState, setSocialStateRaw] = useState<SocialState>({});
  // Mirrors the state synchronously, so a refetch that resolves before the next render reconciles
  // against what the member already sees.
  const socialRef = useRef<SocialState>({});
  const setSocialState = useCallback((next: SocialState | ((current: SocialState) => SocialState)) => {
    socialRef.current = typeof next === 'function' ? next(socialRef.current) : next;
    setSocialStateRaw(socialRef.current);
  }, []);
  /** Link states confirmed by a successful mutation that a refetch has not yet reflected. */
  const expectedSocial = useRef<SocialExpectations>({});
  const [pendingUnlink, setPendingUnlink] = useState<'GOOGLE' | 'APPLE' | null>(null);
  const [startOverOpen, setStartOverOpen] = useState(false);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  /** Latest identity read wins; an older one that resolves later is dropped. */
  const identitySeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Background re-read of the identity user after a change (and on load). Never throws. It reconciles
   * rather than replaces: a confirmed link/unlink is not undone by a read that predates it.
   */
  const refreshIdentity = useCallback(async () => {
    const userId = currentUser?.id;
    if (!userId) return;
    const seq = ++identitySeq.current;
    try {
      const identityUser = await IdentityApi.getUser(userId);
      if (!mounted.current || seq !== identitySeq.current) return;
      if (identityUser?.email) setCurrentEmail(identityUser.email);
      if (identityUser?.phoneNumber) setCurrentPhone(identityUser.phoneNumber);
      if (identityUser?.username) usernameRef.current = identityUser.username;
      const { state, expected } = reconcileSocial(
        socialRef.current,
        socialFromUser(identityUser),
        expectedSocial.current
      );
      expectedSocial.current = expected;
      setSocialState(state);
    } catch {
      // Identity lookup is best-effort enrichment
    }
  }, [currentUser?.id, setSocialState]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const user = await getCognitoAuth().getCurrentUser();
        if (!cancelled && user?.email) setCurrentEmail((current) => current ?? user.email);
      } catch {
        // Ignore
      }
    })();
    void refreshIdentity();
    return () => {
      cancelled = true;
    };
  }, [refreshIdentity]);

  // WebOTP auto-extraction lifecycle when the phone verification step is active
  useEffect(() => {
    if (phoneStep !== 'verify' || !phoneEditing) {
      phoneOtpAbortRef.current?.abort();
      phoneOtpAbortRef.current = null;
      return;
    }
    if (typeof window === 'undefined' || !('OTPCredential' in window)) return;
    const ac = new AbortController();
    phoneOtpAbortRef.current = ac;
    void (navigator.credentials as unknown as {
      get: (opts: { otp: { transport: string[] }; signal: AbortSignal }) => Promise<{ code?: string } | null>;
    })
      .get({ otp: { transport: ['sms'] }, signal: ac.signal })
      .then((cred) => {
        if (cred?.code) {
          setPhoneOtp(cred.code);
          phoneOtpFormRef.current?.requestSubmit();
        }
      })
      .catch(() => {
        /* Ignore AbortError or unsupported browser cancel */
      });
    return () => {
      ac.abort();
      phoneOtpAbortRef.current = null;
    };
  }, [phoneStep, phoneEditing]);

  const handleAddEmailRequest = () =>
    run('email_request', async () => {
      if (!email.trim() || !email.includes('@')) {
        showToast('Please enter a valid email.', 'error');
        return;
      }
      try {
        await IdentityApi.requestEmailOtp(email.trim());
        setEmailStep('verify');
        showToast('Verification code sent to email.', 'info');
      } catch (err: any) {
        showToast(emailCodeBlockedMessage(err) ?? (err?.message || 'Could not send verification code.'), 'error');
      }
    });

  const handleAddEmailVerify = () =>
    run('email_verify', async () => {
      if (!emailOtp.trim()) {
        showToast('Please enter the verification code.', 'error');
        return;
      }
      const previous = currentEmail;
      try {
        await IdentityApi.linkEmail(email.trim(), emailOtp.trim());
      } catch (err: any) {
        setCurrentEmail(previous);
        showToast(err?.message || 'Could not verify email.', 'error');
        return;
      }
      // Linked: show it now, then reconcile in the background.
      identitySeq.current += 1;
      setCurrentEmail(email.trim());
      setEmailStep('input');
      setEmailOtp('');
      setEmailEditing(false);
      showToast(previous ? `Email changed. ${email.trim()} replaces ${previous}.` : 'Email linked successfully!', 'success');
      notifyAccountChanged('identity');
      void refreshIdentity();
    });

  const googleLinked = Boolean(socialState.googleId);
  const appleLinked = Boolean(socialState.appleId);
  const googleBusy = isBusy('google');
  const appleBusy = isBusy('apple');

  const handleLinkGoogle = () => {
    if (googleLinked) {
      setPendingUnlink('GOOGLE');
      return;
    }
    void run('google', async () => {
      const previous = socialRef.current;
      try {
        await linkGoogleAccount();
      } catch (err: any) {
        setSocialState(previous);
        showToast(err?.message || 'Could not link Google account.', 'error');
        return;
      }
      // Linked: flip the control now. The refetch only adds details (the Google email) and cannot flip
      // it back, because the expectation keeps a stale read from undoing a confirmed link.
      identitySeq.current += 1;
      expectedSocial.current = { ...expectedSocial.current, google: true };
      setSocialState((s) => ({ ...s, googleId: s.googleId ?? LINKED_PLACEHOLDER }));
      showToast('Google account linked successfully!', 'success');
      notifyAccountChanged('identity');
      void refreshIdentity();
    });
  };

  const handleLinkApple = async () => {
    if (appleLinked) {
      setPendingUnlink('APPLE');
      return;
    }
    showToast('Apple linking will be available soon.', 'info');
    // Implement Apple JS linking here once configured
  };

  const confirmUnlinkSocial = () => {
    if (!pendingUnlink) return;
    const provider = pendingUnlink;
    const key = provider === 'GOOGLE' ? 'google' : 'apple';
    const label = provider === 'GOOGLE' ? 'Google' : 'Apple';
    void run(key, async () => {
      const previous = socialRef.current;
      try {
        await IdentityApi.unlinkSocial(provider);
      } catch (err: any) {
        setSocialState(previous);
        showToast(err?.message || `Could not unlink ${label} account.`, 'error');
        return;
      }
      identitySeq.current += 1;
      expectedSocial.current = { ...expectedSocial.current, [key]: false };
      setSocialState((s) =>
        provider === 'GOOGLE'
          ? { ...s, googleId: undefined, googleEmail: undefined }
          : { ...s, appleId: undefined, appleEmail: undefined }
      );
      setPendingUnlink(null);
      showToast(`${label} account unlinked.`, 'success');
      notifyAccountChanged('identity');
      void refreshIdentity();
    });
  };

  const handleRequestPhoneUpdateOtp = () =>
    run('phone_request', async () => {
      if (!phoneDraft.isValid) {
        showToast('Enter a valid phone number.', 'error');
        return;
      }
      if (phoneLock) return;
      setPhoneRequestError(null);
      const target = phoneDraft.e164;
      try {
        await IdentityApi.requestPhoneUpdateOtp(target);
        setPhoneStep('verify');
        showToast('Verification code sent by SMS.', 'info');
      } catch (err) {
        const refusal = smsCodeRefusal(err);
        phoneSendLock.lockAfter(refusal, target);
        const message = refusal?.message ?? errorMessage(err, 'Could not send verification code.');
        setPhoneRequestError(message);
        showToast(message, 'error');
      }
    });

  const handleVerifyPhoneUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    phoneOtpAbortRef.current?.abort();
    phoneOtpAbortRef.current = null;
    void run('phone_verify', async () => {
      if (!phoneOtp.trim()) {
        showToast('Please enter the 6-digit verification code.', 'error');
        return;
      }
      try {
        await IdentityApi.updatePhoneNumber(phoneDraft.e164, phoneOtp.trim());
      } catch (err: any) {
        showToast(err?.message || 'Could not update phone number.', 'error');
        return;
      }
      identitySeq.current += 1;
      setCurrentPhone(phoneDraft.e164);
      setPhoneEditing(false);
      setPhoneStep('input');
      setPhoneOtp('');
      showToast('Phone number updated.', 'success');
      void refreshIdentity();
    });
  };

  const handleDeleteProfile = () =>
    run('delete', async () => {
    if (deleteConfirmText !== 'DELETE') {
      showToast('Type DELETE to confirm.', 'error');
      return;
    }
    if (!currentUser?.id) {
      showToast('No user ID found.', 'error');
      return;
    }
    const accountSub = currentUser.userId || currentUser.id;
    // Read before the delete, while the session can still ask Cognito. Never throws.
    let passkeyUserHandle: string | null = null;
    try {
      passkeyUserHandle = await accountPasskeyUserHandle(accountSub, getCognitoAuth());
    } catch {
      /* no handle: the password manager just isn't told */
    }
    // This browser signs itself out below; an ACCOUNT_CLOSED notification or the revoked session must
    // not sign it out a second time (lib/session-ended.ts).
    markAccountDeletionRequestedHere();
    try {
      await ProfileApi.delete(currentUser.id);
      // The account is gone: don't offer it on this browser's sign-in screen any more, and ask the
      // password manager to hide its passkeys.
      forgetRememberedAccount(accountSub);
      forgetDeletedAccountCredentials({
        passkeyUserHandle,
        identifiers: [currentPhone, currentEmail, usernameRef.current],
      });
      showToast('Profile deletion initiated. You will be signed out shortly.', 'success');
      // Sign out after a brief delay
      setTimeout(async () => {
        try {
          await getCognitoAuth().logout();
          window.location.href = '/';
        } catch {
          window.location.href = '/';
        }
      }, 2000);
    } catch (err: any) {
      clearAccountDeletionRequestedHere();
      showToast(err?.message || 'Could not delete profile.', 'error');
    }
    });

  return (
    <div className="border border-border p-4 sm:p-8 space-y-8 bg-surface-card text-text">
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <Settings className={`${ICON_SECTION.section.headingIcon} text-accent shrink-0`} />
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-[0.25em] sm:tracking-[0.3em] font-black text-accent">
            Account Connections
          </div>
          <p className="mt-1 text-xs opacity-50 leading-relaxed">
            Manage your connected accounts, email, and security methods.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 md:gap-10 pt-4 border-t border-border">
        {/* Left Column */}
        <div className="space-y-10 min-w-0">
          {/* Email Section */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mail className={`${ICON_SECTION.section.rowIcon} text-text-muted`} />
                <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-60">
                  Email Address
                </span>
              </div>
              {currentEmail && !emailEditing && (
                <button
                  type="button"
                  onClick={() => {
                    setEmailEditing(true);
                    setEmailStep('input');
                    setEmail('');
                    setEmailOtp('');
                  }}
                  {...trackProps(UiElement.SETTINGS_EMAIL_MANAGE)}
                  aria-label="Change email"
                  className="text-[10px] uppercase tracking-[0.2em] font-bold text-accent hover:opacity-80"
                >
                  Change
                </button>
              )}
            </div>
            {currentEmail && !emailEditing ? (
              <div className="text-sm font-medium p-3 bg-surface border border-border inline-flex flex-wrap items-center gap-x-2 gap-y-1 max-w-full break-all">
                <span>{currentEmail}</span> <span className="text-green-600 text-xs">✓ Verified</span>
              </div>
            ) : (
              <div className="space-y-4">
                {currentEmail && (
                  <p className="text-xs text-text-muted max-w-sm" data-testid="email-change-note">
                    Your account has one email. We&apos;ll send a code to the new one: once you verify it, it
                    replaces {currentEmail}. Until then {currentEmail} stays linked.
                  </p>
                )}
                {emailStep === 'input' ? (
                  <div className="flex gap-2 w-full max-w-sm">
                    <input
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="field-input flex-1 min-w-0"
                    />
                    <button
                      onClick={handleAddEmailRequest}
                      disabled={isBusy('email_request')}
                      {...trackProps(UiElement.SETTINGS_EMAIL_MANAGE)}
                      className="py-2 px-4 bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50 shrink-0"
                    >
                      {isBusy('email_request') ? <Loader className="w-3 h-3 animate-spin" /> : 'Add'}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2 w-full max-w-sm">
                    <input
                      value={emailOtp}
                      onChange={(e) => setEmailOtp(e.target.value)}
                      placeholder="000000"
                      inputMode="numeric"
                      className="field-input flex-1 min-w-[8rem] tracking-widest"
                    />
                    <button
                      onClick={handleAddEmailVerify}
                      disabled={isBusy('email_verify')}
                      {...trackProps(UiElement.SETTINGS_EMAIL_MANAGE)}
                      className="py-2 px-4 bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50 shrink-0"
                    >
                      {isBusy('email_verify') ? <Loader className="w-3 h-3 animate-spin" /> : 'Verify'}
                    </button>
                    <button
                      onClick={() => {
                        setEmailStep('input');
                        setEmailEditing(false);
                      }}
                      {...trackProps(UiElement.SETTINGS_EMAIL_MANAGE, { action: 'dismiss' })}
                      className="py-2 px-4 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:bg-surface-hover text-text shrink-0"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Phone Number Section */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Phone className={`${ICON_SECTION.section.rowIcon} text-text-muted`} />
                <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-60">
                  Phone Number
                </span>
              </div>
              {currentPhone && !phoneEditing && (
                /* TODO(telemetry-parity): promote settings.phone_update to include "web" in telemetry catalog */
                <button
                  type="button"
                  onClick={() => {
                    setPhoneEditing(true);
                    setPhoneStep('input');
                    setPhoneOtp('');
                  }}
                  data-track-exempt="disabled: pending telemetry web parity enablement for settings.phone_update"
                  className="text-[10px] uppercase tracking-[0.2em] font-bold text-accent hover:opacity-80"
                >
                  Change
                </button>
              )}
            </div>

            {currentPhone && !phoneEditing ? (
              <div className="text-sm font-medium p-3 bg-surface border border-border inline-flex flex-wrap items-center gap-x-2 gap-y-1 max-w-full break-all">
                <span>{currentPhone}</span> <span className="text-green-600 text-xs">✓ Verified</span>
              </div>
            ) : (
              <div className="space-y-3">
                {phoneStep === 'input' ? (
                  <>
                    {currentPhone && (
                      <p className="text-xs text-text-muted max-w-sm" data-testid="phone-change-note">
                        You sign in with your phone number. We&apos;ll text a code to the new number: once you
                        verify it, it replaces {currentPhone} and you sign in with the new one. Until then{' '}
                        {currentPhone} keeps working.
                      </p>
                    )}
                    <PhoneNumberInput
                      label={currentPhone ? 'New phone number' : 'Phone number'}
                      initialE164={currentPhone ?? undefined}
                      onChange={setPhoneDraft}
                      disabled={isBusy('phone_request')}
                    />
                    {phoneRequestError && (
                      <p role="alert" data-testid="phone-request-error" className="text-xs text-red-600 max-w-sm">
                        {phoneRequestError}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {/* TODO(telemetry-parity): promote settings.phone_update to include "web" in telemetry catalog */}
                      <button
                        type="button"
                        onClick={handleRequestPhoneUpdateOtp}
                        disabled={isBusy('phone_request') || !phoneDraft.isValid || Boolean(phoneLock)}
                        data-track-exempt="disabled: pending telemetry web parity enablement for settings.phone_update"
                        className="py-2 px-4 bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50"
                      >
                        {isBusy('phone_request') ? (
                          <Loader className="w-3 h-3 animate-spin" />
                        ) : phoneLock ? (
                          lockedLabel('Send code', phoneLock)
                        ) : (
                          'Send code'
                        )}
                      </button>
                      {phoneEditing && (
                        <button
                          type="button"
                          onClick={() => {
                            setPhoneEditing(false);
                            setPhoneStep('input');
                            setPhoneOtp('');
                            setPhoneRequestError(null);
                          }}
                          data-track-exempt="duplicate: cancel dismisses phone editor"
                          className="py-2 px-4 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:bg-surface-hover text-text"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <form ref={phoneOtpFormRef} onSubmit={handleVerifyPhoneUpdate} className="space-y-2 max-w-sm">
                    <label
                      htmlFor="settings-phone-otp"
                      className="block text-[10px] uppercase tracking-[0.2em] font-bold opacity-70"
                    >
                      Verification code
                    </label>
                    <p id="settings-phone-otp-hint" className="text-xs opacity-60">
                      Enter the 6-digit code sent to {phoneDraft.e164}.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <input
                        id="settings-phone-otp"
                        name="otp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="\d{6}"
                        maxLength={6}
                        aria-describedby="settings-phone-otp-hint"
                        required
                        value={phoneOtp}
                        onChange={(e) => setPhoneOtp(e.target.value)}
                        placeholder="000000"
                        className="field-input flex-1 min-w-[8rem] font-mono tracking-widest"
                      />
                      {/* TODO(telemetry-parity): promote settings.verify_code_submit to include "web" in telemetry catalog */}
                      <button
                        type="submit"
                        disabled={isBusy('phone_verify')}
                        data-track-exempt="disabled: pending telemetry web parity enablement for settings.verify_code_submit"
                        className="py-2 px-4 bg-accent text-bg text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50 shrink-0"
                      >
                        {isBusy('phone_verify') ? (
                          <Loader className="w-3 h-3 animate-spin" />
                        ) : (
                          'Verify'
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPhoneStep('input')}
                        data-track-exempt="duplicate: cancel returns to phone input"
                        className="py-2 px-4 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:bg-surface-hover text-text shrink-0"
                      >
                        Back
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Social Accounts */}
          <div className="space-y-4">
            <span className="text-[9px] uppercase tracking-[0.25em] font-black opacity-60 block">
              Social Sign-in
            </span>
            <div className="flex flex-col sm:flex-row gap-4">
              <button
                onClick={handleLinkGoogle}
                disabled={googleBusy}
                aria-busy={googleBusy}
                {...trackProps(UiElement.SETTINGS_GOOGLE_LINK, {
                  value: googleLinked ? 'unlink' : 'link',
                })}
                className="py-3 px-4 sm:px-6 border border-border bg-surface hover:bg-surface-hover text-text hover:border-accent transition-colors text-[10px] uppercase tracking-[0.18em] sm:tracking-[0.2em] font-black disabled:opacity-50 inline-flex items-center justify-center gap-2 flex-1 min-w-0 max-w-full break-all text-center"
              >
                {isBusy('google') ? <Loader className="w-4 h-4 animate-spin shrink-0" /> : <Chrome className="w-4 h-4 shrink-0" />}
                {googleLinked
                  ? `Unlink Google${socialState.googleEmail ? ` (${socialState.googleEmail})` : ''}`
                  : 'Link Google'}
              </button>
              <button
                onClick={handleLinkApple}
                disabled={appleBusy}
                aria-busy={appleBusy}
                {...trackProps(UiElement.SETTINGS_APPLE_LINK, {
                  value: appleLinked ? 'unlink' : 'link',
                })}
                className="py-3 px-4 sm:px-6 border border-border bg-black text-white dark:bg-white dark:text-black hover:opacity-90 transition-opacity text-[10px] uppercase tracking-[0.18em] sm:tracking-[0.2em] font-black disabled:opacity-50 inline-flex items-center justify-center gap-2 flex-1 min-w-0 max-w-full break-all text-center"
              >
                {isBusy('apple') ? <Loader className="w-4 h-4 animate-spin shrink-0" /> : <Apple className="w-4 h-4 shrink-0" />}
                {appleLinked
                  ? `Unlink Apple${socialState.appleEmail ? ` (${socialState.appleEmail})` : ''}`
                  : 'Link Apple'}
              </button>
            </div>
          </div>
        </div>

        {/* Right Column */}
        <div className="space-y-10 min-w-0">
          <PasskeysSection userId={currentUser?.id} />
        </div>
      </div>

      {/* Danger Zone - Start over with new encryption keys, Delete Profile */}
      <div className="pt-8 border-t border-destructive/20 space-y-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <History className={`${ICON_SECTION.section.headingIcon} text-destructive shrink-0`} />
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-[0.25em] sm:tracking-[0.3em] font-black text-destructive">
              Start over with new encryption keys
            </div>
            <p className="mt-1 text-xs opacity-50 leading-relaxed">
              Only if you can&rsquo;t restore your earlier messages with a passkey or another device. Earlier
              messages can no longer be restored anywhere after this.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setStartOverOpen(true)}
          disabled={!currentUser?.id}
          {...trackProps(UiElement.CHAT_HISTORY_RECOVER_STEP, { value: 'reset_open', context: Screen.SETTINGS })}
          className="py-3 px-6 border-2 border-destructive/30 text-destructive hover:bg-destructive/10 transition-colors text-[10px] uppercase tracking-[0.2em] font-black inline-flex items-center gap-2 disabled:opacity-50"
        >
          <History className="w-4 h-4" />
          Start over
        </button>
      </div>

      <div className="pt-8 border-t border-destructive/20 space-y-4">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <AlertTriangle className={`${ICON_SECTION.section.headingIcon} text-destructive shrink-0`} />
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-[0.25em] sm:tracking-[0.3em] font-black text-destructive">
              Danger Zone
            </div>
            <p className="mt-1 text-xs opacity-50 leading-relaxed">
              Permanently delete your profile, media, and all associated data. This action cannot be undone.
            </p>
          </div>
        </div>

        {!showDeleteConfirm ? (
          <button
            onClick={() => setShowDeleteConfirm(true)}
            {...trackProps(UiElement.SETTINGS_DELETE_ACCOUNT_OPEN)}
            className="py-3 px-6 border-2 border-destructive/30 text-destructive hover:bg-destructive/10 transition-colors text-[10px] uppercase tracking-[0.2em] font-black inline-flex items-center gap-2"
          >
            <Trash2 className="w-4 h-4" />
            Delete Profile
          </button>
        ) : (
          <div className="space-y-4 p-4 sm:p-6 border-2 border-destructive/30 bg-destructive/5">
            <p className="text-sm font-medium text-destructive">
              ⚠️ This will permanently delete your account, profile, photos, messages, and all data.
            </p>
            <p className="text-xs opacity-70">Type <span className="font-mono font-bold">DELETE</span> to confirm:</p>
            <div className="flex flex-wrap gap-2 max-w-md">
              <input
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="DELETE"
                className="field-input flex-1 min-w-[8rem] font-mono"
                autoFocus
              />
              <button
                onClick={handleDeleteProfile}
                disabled={isBusy('delete') || deleteConfirmText !== 'DELETE'}
                {...trackProps(UiElement.SETTINGS_DELETE_ACCOUNT_CONFIRM)}
                className="py-2 px-4 bg-destructive text-white text-[10px] uppercase tracking-[0.2em] font-black shadow hover:opacity-90 disabled:opacity-50 shrink-0"
              >
                {isBusy('delete') ? <Loader className="w-3 h-3 animate-spin" /> : 'Confirm Delete'}
              </button>
              <button
                onClick={() => {
                  setShowDeleteConfirm(false);
                  setDeleteConfirmText('');
                }}
                disabled={isBusy('delete')}
                {...trackProps(UiElement.SETTINGS_DELETE_ACCOUNT_CONFIRM, { action: 'dismiss' })}
                className="py-2 px-4 border border-border text-[10px] uppercase tracking-[0.2em] font-bold hover:bg-surface-hover text-text shrink-0 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      <StartOverDialog
        userId={currentUser?.id}
        open={startOverOpen}
        onClose={() => setStartOverOpen(false)}
      />

      <ModalDialog
        open={Boolean(pendingUnlink)}
        onClose={() => !(googleBusy || appleBusy) && setPendingUnlink(null)}
        labelledBy="unlink-social-title"
        className="max-w-sm max-h-[90dvh] overflow-y-auto rounded-2xl bg-surface-card border border-border p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <h3 id="unlink-social-title" className="text-sm font-semibold text-text">
          Unlink {pendingUnlink === 'GOOGLE' ? 'Google' : 'Apple'}?
        </h3>
        <p className="text-xs text-text-secondary leading-relaxed">
          You&rsquo;ll no longer be able to sign in with {pendingUnlink === 'GOOGLE' ? 'Google' : 'Apple'}
          . Make sure you still have a phone number, email, or passkey on your account.
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setPendingUnlink(null)}
            disabled={googleBusy || appleBusy}
            data-track-exempt="duplicate: cancel dismisses social unlink confirmation"
            className="px-4 py-2 border border-border rounded-lg text-xs font-medium text-text hover:bg-surface-hover"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={googleBusy || appleBusy}
            aria-busy={googleBusy || appleBusy}
            onClick={confirmUnlinkSocial}
            {...trackProps(
              pendingUnlink === 'GOOGLE'
                ? UiElement.SETTINGS_GOOGLE_LINK
                : UiElement.SETTINGS_APPLE_LINK,
              { value: 'unlink' }
            )}
            className="px-4 py-2 bg-red-600 text-white rounded-lg text-xs font-semibold hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-2"
          >
            {(googleBusy || appleBusy) && <Loader className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            Unlink
          </button>
        </div>
      </ModalDialog>
    </div>
  );
}
