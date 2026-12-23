import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { AlertCircle, ChevronDown, Fingerprint, KeyRound, Loader, Trash2 } from 'lucide-react';
import { getCognitoAuth } from '../../lib/cognito-auth';
import { errorMessage } from '../../lib/api-errors';
import { useToast } from '../common/Toast';
import { AppleIcon, GoogleIcon } from '../common/BrandIcons';
import { PhoneNumberInput } from '../common/PhoneNumberInput';
import { SiteHeader } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { Seo } from '../common/Seo';
import { ROUTE_SEO } from '../../config/seo-routes';
import { SOCIALS } from '../common/socials';
import { useAppStore } from '../../store/app-store';
import { isProviderCancel, normalizeUsername, passwordError, PASSWORD_RULES_COPY, usernameFormatError } from '../../lib/account-setup';
import { UiElement, trackProps, trackScreenView, Screen } from '../../lib/analytics/analytics';
import { isLocalDevHost } from '../../lib/local-dev';
import { LocalUnavailableButton } from '../common/LocalUnavailableButton';
import {
  accountLabel,
  forgetRememberedAccount,
  loadRememberedAccounts,
  passkeyAccounts,
  hideRememberedAccount,
  recordSignIn,
  rememberedPasskeyAccountFor,
  type RememberedAccount,
} from '../../lib/remembered-accounts';
import {
  restrictToCredential,
  supportsCredentialHints,
  supportsImmediatePasskey,
  withCredentialRequest,
} from '../../lib/passkey-immediate';
import {
  PASSKEY_PROMPT_GAP_MS,
  runPasskeyPrompt,
  PASSKEY_SIGN_IN_COPY,
  choosePasskeyAccount,
  describePasskeySignInError,
  findPasskeyAccount,
  type PasskeyChoice,
  type PasskeySignInTarget,
} from '../../lib/passkey-account-picker';
import { signalUnknownPasskeyCredential } from '../../lib/passkey-user-details';
import { classifySignInSecret, showsSignInSecretAsCode } from '../../lib/sign-in-secret';
import { dialCodeDisplay, groupDigits, splitE164 } from '../../lib/phone-numbers';
import { NEW_PASSWORD_AUTOFILL } from '../../lib/password-autofill';
import { clearSignedOutNotice, peekSignedOutNotice } from '../../lib/session-ended';
import {
  accountDeletingMessage,
  isTriggerFailureText,
  signInRefusalCode,
  signInRefusalMessage,
  signInRestriction,
} from '../../lib/existing-account';
import { restrictedLocationState, restrictionFromLocationState } from '../../lib/account-restricted';
import { AccountRestricted } from './AccountRestricted';
import { clearDeletedAccountLocalData } from '../../lib/deleted-account-cleanup';
import { SMS_CODE_COPY, lockedLabel, smsCodeRefusal } from '../../lib/sms-code-request';
import { useSendLock } from '../../hooks/use-send-lock';
import { AutofillUsernameField } from '../common/AutofillUsernameField';
import {
  canGetSavedPassword,
  getSavedPassword,
  identifierKind,
  normalizeIdentifier,
  offerToSavePassword,
  savedIdentifiers,
} from '../../lib/saved-password';

/**
 * Sign in with a phone number, an email or a username. For a phone number or email, "Sign in" never
 * asks Cognito about the typed identifier (USER_AUTH's answers showed whether an account exists): it
 * tries a passkey only for an account remembered on this browser with one (signing in as its Cognito
 * username), otherwise (or if the passkey is cancelled or fails) it sends a one-time code. The
 * code step then takes the code or, for members who set one, the password (USER_PASSWORD_AUTH). A
 * username signs in with a password only (it is a Cognito sign-in alias, `preferred_username`, with
 * nowhere to send a code). "Use a Passkey" is the only passkey sign-in for a typed identifier. All of
 * this is handled directly by Cognito (no backend call); only social sign-in uses the federated
 * redirect.
 */
type IdentifierMode = 'phone' | 'email' | 'username';

const IDENTIFIER_MODES: readonly { mode: IdentifierMode; label: string }[] = [
  { mode: 'phone', label: 'Phone' },
  { mode: 'email', label: 'Email' },
  { mode: 'username', label: 'Username' },
];

/** At most this many saved identifiers are suggested under the identifier box. */
const MAX_SAVED_SUGGESTIONS = 3;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An in-page tap that starts a passkey step (see `passkeyAction`). */
type PasskeyAction = { label: string; value: 'identifier' | 'discoverable'; run: () => void };

/** What "Use a Passkey" found in the visible identifier box. */
type TypedPasskeyIdentifier =
  | { kind: 'empty' }
  | { kind: 'identifier'; value: string }
  | { kind: 'invalid'; message: string };

/**
 * What a failed sign-in step tells the member: the sign-in gate's refusal (the account is being
 * deleted, paused, banned or not a member, or too many wrong codes; lib/existing-account.ts) when it
 * is one, else the error's text ({@link errorMessage}: an SDK error's `error`, never its "UnknownError"
 * placeholder), else `fallback`. A Lambda trigger's raw text ("… failed with error CODE.") with a code
 * this app does not know is never shown: `fallback` instead.
 */
export function signInFailureMessage(err: unknown, fallback: string): string {
  return signInRefusalMessage(err) ?? readableErrorMessage(err, fallback);
}

function readableErrorMessage(err: unknown, fallback: string): string {
  return isTriggerFailureText(err) ? fallback : errorMessage(err, fallback);
}

/**
 * {@link signInFailureMessage} for a step that may send a code (or a password sign-in, which the same
 * WAF guards): also why the code can't be sent (+91 only, limits, a pause, a WAF block;
 * lib/sms-code-request.ts). Google and Apple sign-in keep {@link signInFailureMessage}.
 */
export function codeRequestFailureMessage(err: unknown, fallback: string): string {
  return (
    signInRefusalMessage(err) ?? smsCodeRefusal(err, { cognito: true })?.message ?? readableErrorMessage(err, fallback)
  );
}

/** A phone number grouped the way it is typed ("+91 81309 28886"); anything else as is. */
export function displayIdentifier(identifier: string): string {
  const split = identifier.startsWith('+') ? splitE164(identifier) : null;
  return split ? `${dialCodeDisplay(split.country)} ${groupDigits(split.national, split.country.dialCode)}` : identifier;
}

export const SIGN_IN_COPY = {
  intro: {
    phone:
      'Pick your country and enter your number. If this device has your passkey we\u2019ll use it, otherwise we\u2019ll text you a code.',
    email:
      'Enter the email on your account. If this device has your passkey we\u2019ll use it, otherwise we\u2019ll email you a code.',
    username: 'Enter your username and password.',
  } satisfies Record<IdentifierMode, string>,
  codeOrPasswordHeading: 'Enter code or password',
  /** Doesn't say whether the account exists: the backend answers an unknown number like a real one. */
  codeOrPasswordSubtitle: (identifier: string) =>
    identifier.startsWith('+')
      ? 'If this number has a OneHook account, we\u2019ve texted it a 6-digit code. Enter it, or your password if you\u2019ve set one.'
      : 'If this email has a OneHook account, we\u2019ve emailed it a 6-digit code. Enter it, or your password if you\u2019ve set one.',
  /** "Sent to +91 81309 28886" (grouped like the input), or "Sent to you@example.com". */
  sentTo: (identifier: string) => `Sent to ${displayIdentifier(identifier)}`,
  wrongIdentifier: (identifier: string) => (identifier.startsWith('+') ? 'Wrong number?' : 'Wrong email?'),
  codeOrPasswordLabel: 'Code or password',
  emptySecret: 'Enter the code we sent, or your password.',
  /**
   * Amplify drops the code's sign-in session when a password attempt fails, so the code that was sent
   * can no longer be checked; the member gets a fresh one with Resend.
   */
  wrongPassword: 'That password isn\u2019t right. Try again, or tap Resend code and enter the new code.',
  codeNeedsResend: 'Tap Resend code to get a new code, then enter it.',
  useSavedPassword: 'Use a saved password',
  /** The suggestion chips under the identifier box (identifiers with a password saved here). */
  savedIdentifiersLabel: 'Saved sign-ins on this browser',
  savedPasswordsChip: 'Saved passwords',
} as const;

/** A password the member typed and signs in with, offered to the browser to save once signed in. */
/** `force`: a newly set password, offered even when this identifier is already saved (it replaces it). */
type PasswordToSave = { id: string; password: string; force?: boolean };

/**
 * The sign-in route. A sign-in refused because the account is banned or suspended, or a session ended for
 * that reason (hooks/use-session-ended.ts), hands the restriction over as location state; the route then
 * shows the restricted screen (components/auth/AccountRestricted.tsx) until the member chooses to verify
 * their number, which brings the sign-in form back.
 */
export function Login() {
  const location = useLocation();
  const navigate = useNavigate();
  const restriction = restrictionFromLocationState(location.state);
  if (restriction) {
    return (
      <>
        <Seo {...ROUTE_SEO['/login']} path="/login" />
        <AccountRestricted
          restriction={restriction}
          onVerify={() => navigate('/login', { replace: true, state: null })}
        />
      </>
    );
  }
  return <SignInForm />;
}

function SignInForm() {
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
  /** `isEmpty`: no digits typed (unknown until the phone input reports, e.g. right after a refill). */
  const [phone, setPhone] = useState<{ e164: string; isValid: boolean; isEmpty?: boolean }>({
    e164: '',
    isValid: false,
    isEmpty: true,
  });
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
  // A username has no OTP: username mode always signs in with a password.
  const usePassword = identifierMode === 'username';
  const [step, setStep] = useState<'IDENTIFIER' | 'OTP' | 'SET_PASSWORD'>('IDENTIFIER');
  /**
   * The code step takes the code or the password when it follows a code we sent for a phone or email
   * sign-in. After a password sign-in that asks for a further code (MFA) it takes that code only.
   */
  const [codeAcceptsPassword, setCodeAcceptsPassword] = useState(true);
  /** False once a failed password attempt has ended the code's sign-in session (see SIGN_IN_COPY). */
  const [codeSessionLive, setCodeSessionLive] = useState(true);
  /** Caret of the code-or-password box, restored when it switches between text and password. */
  const secretInputRef = useRef<HTMLInputElement>(null);
  const secretSelection = useRef<[number | null, number | null]>([null, null]);
  /**
   * "Use a saved password" put the box in password mode (so the browser offers its saved passwords on
   * it) whatever it holds. Only until the member edits it: a typed code goes back to a text
   * one-time-code box, so no browser ever sees it in a password field and offers to save it.
   */
  const [secretForcedPassword, setSecretForcedPassword] = useState(false);
  // Empty, the box is a password field so the browser offers the saved password for this account; it
  // turns into a visible one-time-code box as soon as it holds digits only.
  const secretMasked =
    codeAcceptsPassword && (secretForcedPassword || code.trim() === '' || !showsSignInSecretAsCode(code));
  /** A password sign-in waiting on a further code (MFA): saved once that code signs in. */
  const pendingPasswordSave = useRef<PasswordToSave | null>(null);
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  /** Sign in (code) and Resend stay disabled until a refused request's `retryAt` (lib/sms-code-request.ts). */
  const sendLock = useSendLock();
  const [error, setError] = useState<string | null>(null);
  /** Why this browser was signed out (account being deleted, session revoked; lib/session-ended.ts). */
  const [signedOutNotice] = useState<string | null>(() => peekSignedOutNotice());
  useEffect(() => {
    if (signedOutNotice) clearSignedOutNotice();
  }, [signedOutNotice]);

  /**
   * Accounts remembered on this browser (lib/remembered-accounts.ts). The most recently used one with a
   * passkey gets "Continue as <name>": one passkey prompt, nothing typed. It is a shortcut only; every
   * other method below stays on screen.
   */
  const [remembered, setRemembered] = useState<RememberedAccount[]>(() => loadRememberedAccounts());
  const [lastUsedAccount, ...otherAccounts] = passkeyAccounts(remembered);
  const [showOtherAccounts, setShowOtherAccounts] = useState(false);
  /** A remembered account Cognito says no longer exists, offered to be forgotten. */
  const [forgetOffer, setForgetOffer] = useState<RememberedAccount | null>(null);
  /** Shown when "Use a different passkey" could not tell which account the passkey belongs to. */
  const [passkeyNote, setPasskeyNote] = useState<string | null>(null);
  /**
   * The account a passkey chosen in the discoverable picker belongs to: "Continue as <label> with your
   * passkey" starts the sign-in prompt. It takes a tap rather than starting by itself because Safari
   * needs a fresh user gesture for the second WebAuthn request and fails it silently otherwise.
   */
  /** An in-page tap for a passkey step the browser wouldn't open without one (Safari wants a tap). */
  const [passkeyAction, setPasskeyAction] = useState<PasskeyAction | null>(null);
  /** Chrome's Immediate UI mode: the device's passkey list can be checked without showing a QR code. */
  const immediateSupported = useRef(false);
  useEffect(() => {
    if (localDev) return;
    void supportsImmediatePasskey().then((supported) => {
      immediateSupported.current = supported;
    });
  }, [localDev]);

  /**
   * Identifiers this browser has a saved OneHook password for (lib/saved-password.ts), most recent
   * first. Up to three of the selected tab's kind are suggested as chips under the identifier box.
   */
  const [knownIdentifiers, setKnownIdentifiers] = useState<string[]>(() => savedIdentifiers());
  const savedSuggestions = knownIdentifiers
    .filter((id) => identifierKind(id) === identifierMode)
    .slice(0, MAX_SAVED_SUGGESTIONS);
  /** Bumped to remount the phone input, which reads `initialE164` on mount only, with a new number. */
  const [phoneSeed, setPhoneSeed] = useState(0);
  const identifierInputRef = useRef<HTMLInputElement>(null);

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

  // Switching the box between text and password keeps its value; put the caret back where it was.
  useLayoutEffect(() => {
    const input = secretInputRef.current;
    const [start, end] = secretSelection.current;
    if (!input || start === null || document.activeElement !== input) return;
    try {
      input.setSelectionRange(start, end ?? start);
    } catch {
      // Selection is not supported on this input type; nothing to restore.
    }
  }, [secretMasked]);

  /**
   * A sign-in refused because the account is banned or suspended: the restricted screen, with the appeal
   * ticket the refusal carries (lib/existing-account.ts `signInRestriction`). True when it was one.
   */
  const showRestricted = (err: unknown): boolean => {
    const restriction = signInRestriction(err);
    if (!restriction) return false;
    navigate('/login', { replace: true, state: restrictedLocationState(restriction) });
    return true;
  };

  const isSignedInStep = (res: { isSignedIn?: boolean; nextStep?: { signInStep?: string } }) =>
    res?.isSignedIn || res?.nextStep?.signInStep === 'DONE';

  const needsCodeStep = (res: { nextStep?: { signInStep?: string } }) =>
    typeof res?.nextStep?.signInStep === 'string' &&
    res.nextStep.signInStep.startsWith('CONFIRM_SIGN_IN_WITH');

  /** Shows the code step. `acceptsPassword`: the code was sent for a phone/email sign-in. */
  const enterCodeStep = (acceptsPassword: boolean) => {
    setCode('');
    setSecretForcedPassword(false);
    setCodeAcceptsPassword(acceptsPassword);
    setCodeSessionLive(true);
    setStep('OTP');
    setResendCooldown(60);
  };

  /**
   * Handles the result of a password sign-in (identifier step, code step or right after setting one).
   * `save`: a password the member typed, offered to the browser to save once signed in (never one
   * picked from the saved passwords, which is saved already). lib/saved-password.ts never saves a code.
   */
  const finishPasswordSignIn = (
    response: { isSignedIn?: boolean; nextStep?: { signInStep?: string } },
    save?: PasswordToSave
  ) => {
    if (!isSignedInStep(response) && needsCodeStep(response)) {
      // e.g. an additional MFA/OTP challenge.
      pendingPasswordSave.current = save ?? null;
      enterCodeStep(false);
      showToast('Enter the verification code to continue.', 'info');
      return;
    }
    if (save) offerToSavePassword(save.id, save.password, { force: save.force });
    setAuthenticated(true);
    navigate('/auth/setup', { replace: true });
  };

  /** What the identifier box holds for the active mode (no validation), to match it against a lock. */
  const typedTarget = (): string =>
    identifierMode === 'phone' ? (phone.isValid ? phone.e164 : '') : identifierMode === 'email' ? identifier.trim() : '';

  /**
   * The lock on sending a code to `target`. A pause for everyone (SMS_TEMPORARILY_UNAVAILABLE) only
   * holds back numbers: emailed codes still go out.
   */
  const codeLockFor = (target: string) => {
    if (!target) return null;
    const held = sendLock.lockFor(target);
    return held && (held.target !== null || target.startsWith('+')) ? held : null;
  };

  const lockCodeRequests = (err: unknown, target: string) => {
    if (target) sendLock.lockAfter(smsCodeRefusal(err, { cognito: true }), target);
  };

  const signInLock = usePassword ? null : codeLockFor(typedTarget());
  const resendLock = codeLockFor(submittedIdentifier);

  const handleIdentifierSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setPasskeyAction(null);
    setLoading(true);
    pendingPasswordSave.current = null;

    try {
      const submitted = resolveIdentifier();
      if (!submitted) {
        setLoading(false);
        return;
      }
      if (!usePassword && codeLockFor(submitted)) {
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
        finishPasswordSignIn(response, { id: submitted, password });
        return;
      }

      // Phone or email. Cognito is never asked about what was typed (its USER_AUTH answers showed
      // whether an account exists). A passkey is tried only for an account this browser remembers with
      // one, as its Cognito username: its passkeys are the only ones the browser is asked for.
      // Otherwise straight to the code. Passkeys can't run on localhost (lib/local-dev.ts).
      const rememberedAccount = localDev ? null : rememberedPasskeyAccountFor(submitted, loadRememberedAccounts());
      const tryPasskey = rememberedAccount ? () => cognitoAuth.loginWithPasskey(rememberedAccount.username) : null;
      if (tryPasskey) {
        try {
          const passkey = await tryPasskey();
          if (isSignedInStep(passkey)) {
            setAuthenticated(true);
            navigate('/auth/setup', { replace: true });
            return;
          }
        } catch {
          // Cancelled, declined, no passkey on this device, or any other failure: send a code instead.
        }
      }

      // One-time-code flow.
      const response = await cognitoAuth.requestOtp(submitted);
      if (isSignedInStep(response)) {
        setAuthenticated(true);
        navigate('/auth/setup', { replace: true });
      } else {
        enterCodeStep(true);
        showToast(`Verification code sent to your ${identifierLabel}!`, 'info');
      }
    } catch (err: any) {
      console.error('Login error details:', err, JSON.stringify(err));
      if (showRestricted(err)) return;
      // Map Cognito errors to user-friendly messages
      let message = codeRequestFailureMessage(err, 'Sign in failed. Please try again.');
      // The box still holds what was submitted (this render's state).
      if (!usePassword) lockCodeRequests(err, typedTarget());

      // Specifically handle UserNotFoundException if needed
      if (
        err?.name === 'UserNotFoundException' ||
        // error-message-guard: matches Cognito's text, never shown
        (err?.message && err.message.includes('User does not exist'))
      ) {
        message = 'Account not found. Please check your details or sign up.';
      }
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Password sign-in from the code-or-password box, with the identifier the member submitted (a saved
   * password is the account's password whichever identifier it was saved under).
   */
  const signInWithCodeBoxPassword = async (secretPassword: string) => {
    try {
      return await getCognitoAuth().loginWithPassword(submittedIdentifier, secretPassword);
    } catch (err) {
      // A failed attempt ends the code's sign-in session in Amplify; Resend starts a new one.
      setCodeSessionLive(false);
      setResendCooldown(0);
      const name = (err as { name?: string } | null)?.name;
      // error-message-guard: matches Cognito's text, never shown
      const message = err instanceof Error ? err.message : '';
      if (name === 'NotAuthorizedException' && /incorrect username or password/i.test(message)) {
        throw new Error(SIGN_IN_COPY.wrongPassword);
      }
      throw err;
    }
  };

  /** Puts the code-or-password box in password mode and focuses it, so the browser offers its passwords. */
  const showSavedPasswordsOnBox = () => {
    flushSync(() => {
      setLoading(false);
      setSecretForcedPassword(true);
    });
    secretInputRef.current?.focus();
  };

  /**
   * "Use a saved password". Chrome / Edge (Credential Management API): the browser's chooser, then a
   * sign-in with the submitted identifier and the chosen password (the credential's id is ignored; it
   * may be another identifier of the account). It is saved already, so it is not offered for saving.
   * Elsewhere, or when nothing is chosen: the box turns into a password field the browser fills.
   */
  const handleUseSavedPassword = async () => {
    setError(null);
    if (!canGetSavedPassword()) {
      showSavedPasswordsOnBox();
      return;
    }
    setLoading(true);
    const saved = await getSavedPassword();
    if (!saved) {
      showSavedPasswordsOnBox();
      return;
    }
    setSecretForcedPassword(true);
    setCode(saved.password);
    try {
      // Saved under another identifier of this account: also offer it for the one typed.
      const alsoSave =
        normalizeIdentifier(saved.id) !== normalizeIdentifier(submittedIdentifier)
          ? { id: submittedIdentifier, password: saved.password }
          : undefined;
      finishPasswordSignIn(await signInWithCodeBoxPassword(saved.password), alsoSave);
    } catch (err) {
      if (showRestricted(err)) return;
      const message = signInFailureMessage(err, 'Sign in failed. Please try again.');
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  /** Puts `id` in the identifier box of the `kind` tab (switching to it) and focuses the box. */
  const fillIdentifier = (kind: IdentifierMode, id: string) => {
    flushSync(() => {
      setError(null);
      setPasskeyNote(null);
      setPasskeyAction(null);
      setIdentifierMode(kind);
      if (kind === 'phone') {
        setPhone({ e164: id, isValid: false });
        setPhoneSeed((seed) => seed + 1);
      } else {
        setIdentifier(id);
      }
    });
    if (kind === 'phone') document.getElementById('phone-national')?.focus();
    else identifierInputRef.current?.focus();
  };

  /**
   * "Saved passwords" chip (Chrome / Edge only): the browser's chooser, then a password sign-in with
   * the chosen identifier, on its tab. It is saved already, so it is not offered for saving. Nothing
   * chosen: nothing happens.
   */
  const handleSavedPasswordChip = async () => {
    setError(null);
    setLoading(true);
    const saved = await getSavedPassword();
    setKnownIdentifiers(savedIdentifiers());
    if (!saved?.id.trim()) {
      setLoading(false);
      return;
    }
    const kind = identifierKind(saved.id);
    const id =
      kind === 'phone' ? normalizeIdentifier(saved.id) : kind === 'username' ? normalizeUsername(saved.id) : saved.id.trim();
    pendingPasswordSave.current = null;
    fillIdentifier(kind, id);
    if (kind === 'username') setPassword(saved.password);
    setSubmittedIdentifier(id);
    try {
      finishPasswordSignIn(await getCognitoAuth().loginWithPassword(id, saved.password));
    } catch (err) {
      if (showRestricted(err)) return;
      const message = signInFailureMessage(err, 'Sign in failed. Please try again.');
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Before the form's submit event (a click on Verify, or Enter in the box): a code in a box still in
   * password mode goes back to a text one-time-code box first, so no browser offers to save it.
   */
  const unmaskCodeBeforeSubmit = () => {
    if (secretForcedPassword && showsSignInSecretAsCode(code)) flushSync(() => setSecretForcedPassword(false));
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const secret = codeAcceptsPassword
        ? classifySignInSecret(code)
        : code.trim()
          ? ({ kind: 'code', code: code.trim() } as const)
          : ({ kind: 'empty' } as const);
      if (secret.kind === 'empty') {
        throw new Error(codeAcceptsPassword ? SIGN_IN_COPY.emptySecret : 'Please enter the verification code');
      }
      const cognitoAuth = getCognitoAuth();

      if (secret.kind === 'password') {
        const response = await signInWithCodeBoxPassword(secret.password);
        finishPasswordSignIn(response, { id: submittedIdentifier, password: secret.password });
        return;
      }

      if (!codeSessionLive) throw new Error(SIGN_IN_COPY.codeNeedsResend);
      const response = await cognitoAuth.confirmLogin(secret.code);
      if (isSignedInStep(response)) {
        const save = pendingPasswordSave.current;
        pendingPasswordSave.current = null;
        if (save) offerToSavePassword(save.id, save.password, { force: save.force });
        setAuthenticated(true);
        navigate('/auth/setup', { replace: true });
      } else {
        throw new Error('Invalid verification code. Please try again.');
      }
    } catch (err) {
      if (showRestricted(err)) return;
      if (signInRefusalCode(err) === 'OTP_ATTEMPTS_EXCEEDED') {
        // The code was deleted after too many wrong tries: only a new one works (Resend at once).
        setCodeSessionLive(false);
        setResendCooldown(0);
        setCode('');
      }
      const message = signInFailureMessage(err, 'Verification failed. Please try again.');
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
      // Cognito always says the code was sent; a number that can't receive one silently gets nothing.
      showToast(
        target.startsWith('+') ? SMS_CODE_COPY.resetMaybeSent : `Verification code sent to your ${identifierLabel}.`,
        'info'
      );
    } catch (err) {
      const message = codeRequestFailureMessage(err, 'Could not send verification code.');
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
      // Same rule as iOS and the backend (12+ characters with a letter, a number and a symbol), so a
      // password the form accepts is never rejected by Cognito afterwards.
      const invalid = passwordError(password, confirmPassword);
      if (invalid) throw new Error(invalid);
      setLoading(true);
      const cognitoAuth = getCognitoAuth();
      await cognitoAuth.confirmPasswordSet(submittedIdentifier, code.trim(), password);
      // Sign straight in with the new password; if that fails, go back to the identifier step.
      try {
        const response = await cognitoAuth.loginWithPassword(submittedIdentifier, password);
        // A new password: offered even if this identifier is saved, so the saved one is updated.
        finishPasswordSignIn(response, { id: submittedIdentifier, password, force: true });
        setPassword('');
        setConfirmPassword('');
        return;
      } catch (signInErr) {
        if (showRestricted(signInErr)) return;
        // Fall through to the old behaviour.
      }
      showToast('Password set. Sign in with your new password.', 'success');
      setStep('IDENTIFIER');
      setCode('');
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      const message = signInFailureMessage(err, 'Could not set password.');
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
      if (showRestricted(err)) return;
      const message = signInFailureMessage(err, 'Google sign-in failed.');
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
      await getCognitoAuth().signInWithApple();
      setAuthenticated(true);
      navigate('/auth/setup', { replace: true });
    } catch (err) {
      if (isProviderCancel(err)) return;
      if (showRestricted(err)) return;
      const message = signInFailureMessage(err, 'Apple sign-in failed.');
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  };

  /**
   * The identifier in the visible box, for "Use a Passkey": a complete E.164 number on the phone tab,
   * a valid email on the email tab, a valid username on the username tab. Nothing typed is `empty`;
   * anything else typed is `invalid`, with the reason.
   */
  const typedPasskeyIdentifier = (): TypedPasskeyIdentifier => {
    if (identifierMode === 'phone') {
      if (phone.isValid) return { kind: 'identifier', value: phone.e164 };
      return phone.isEmpty === false
        ? { kind: 'invalid', message: 'Check your phone number and try again.' }
        : { kind: 'empty' };
    }
    const trimmed = identifier.trim();
    if (!trimmed) return { kind: 'empty' };
    if (identifierMode === 'username') {
      const username = normalizeUsername(trimmed);
      const invalid = usernameFormatError(username);
      return invalid ? { kind: 'invalid', message: `Check your username. ${invalid}` } : { kind: 'identifier', value: username };
    }
    return EMAIL_PATTERN.test(trimmed)
      ? { kind: 'identifier', value: trimmed }
      : { kind: 'invalid', message: 'Check your email address and try again.' };
  };

  /** Shows a failure inline and as a toast, like the other sign-in errors on this screen. */
  const showFailure = (message: string) => {
    setError(message);
    showToast(message, 'error');
  };

  const clearPasskeyMessages = () => {
    setError(null);
    setForgetOffer(null);
    setPasskeyNote(null);
    setPasskeyAction(null);
  };

  const passkeyGap = (since: number) => {
    const wait = PASSKEY_PROMPT_GAP_MS - (Date.now() - since);
    return wait > 0 ? new Promise((resolve) => setTimeout(resolve, wait)) : Promise.resolve();
  };

  /** Back to the main sign-in screen: no passkey step on screen and no message. */
  const passkeyBackToMain = (note: string | null = null) => {
    setPasskeyAction(null);
    setError(null);
    setPasskeyNote(note);
  };

  /** Shows the in-page tap for a step the browser refused to open on its own. */
  const offerPasskeyTap = (label: string, value: 'identifier' | 'discoverable', run: () => Promise<void>) =>
    setPasskeyAction({
      label,
      value,
      run: () => {
        setPasskeyAction(null);
        void run();
      },
    });

  /**
   * "Use a Passkey" with an identifier typed: that exact account's passkey (the browser shows it, or
   * its QR code for a phone or tablet when it isn't here). Not signed in that way: the other OneHook
   * passkeys on this device, under a line saying there's none for what was typed (skipped when there
   * are none here). Cancelled again: back to the sign-in screen. With nothing typed it is "Use a
   * different passkey" ({@link pickFromDevice}).
   */
  const handlePasskeySignIn = async () => {
    clearPasskeyMessages();
    const typed = typedPasskeyIdentifier();
    if (typed.kind === 'empty') {
      await pickFromDevice({ thenQr: true });
      return;
    }
    if (typed.kind === 'invalid') {
      if (identifierMode === 'phone') setPhoneTouched(true);
      setError(typed.message);
      return;
    }
    const target = typed.value;
    setSubmittedIdentifier(target);
    // The member asked for a passkey sign-in: no first-factor probe of what was typed. A remembered
    // account signs in as its Cognito username; anything else as typed.
    const rememberedAccount = rememberedPasskeyAccountFor(target, remembered);
    await typedPasskeyFlow(target, rememberedAccount?.username ?? target);
  };

  const typedPasskeyFlow = async (target: string, signInAs: string) => {
    const who = displayIdentifier(target);
    setLoading(true);
    let outcome;
    try {
      outcome = await runPasskeyPrompt(() => getCognitoAuth().loginWithPasskey(signInAs));
    } finally {
      setLoading(false);
    }
    const promptEnded = Date.now();
    if (outcome.kind === 'ok' && isSignedInStep(outcome.value)) {
      setAuthenticated(true);
      navigate('/auth/setup', { replace: true });
      return;
    }
    if (outcome.kind === 'not_shown') {
      offerPasskeyTap(PASSKEY_SIGN_IN_COPY.useTypedPasskey(who), 'identifier', () => typedPasskeyFlow(target, signInAs));
      return;
    }
    if (outcome.kind === 'error') {
      if (showRestricted(outcome.error)) return;
      const failure = describePasskeySignInError(outcome.error);
      showFailure(failure.message);
      return;
    }
    // Cancelled (the account's passkey isn't here and no other device was used), or Cognito offered
    // no passkey step: the device's others.
    const noneForAccount = outcome.kind === 'ok' ? PASSKEY_SIGN_IN_COPY.noPasskeyForAccount : null;
    // Without Chrome's silent check, the only sign of OneHook passkeys here is a remembered one.
    if (!immediateSupported.current && !remembered.some((account) => account.hasPasskey)) {
      passkeyBackToMain(noneForAccount);
      return;
    }
    await passkeyGap(promptEnded);
    await pickFromDevice({ headline: PASSKEY_SIGN_IN_COPY.noPasskeyHere(who), thenQr: false, emptyNote: noneForAccount });
  };

  /**
   * The OneHook passkeys on this device (`headline` above them, when given). A pick signs in to that
   * passkey's account. Cancelled, or none here: the QR step when `thenQr` ("Use a different passkey"),
   * else back to the sign-in screen (with `emptyNote` when none was here).
   */
  const pickFromDevice = async (options: { headline?: string; thenQr: boolean; emptyNote?: string | null }) => {
    clearPasskeyMessages();
    // On screen before the browser's sheet opens over it.
    if (options.headline) flushSync(() => setPasskeyNote(options.headline ?? null));
    setLoading(true);
    let outcome;
    try {
      outcome = await runPasskeyPrompt(() =>
        choosePasskeyAccount(remembered, { mode: 'device', immediate: immediateSupported.current })
      );
    } finally {
      setLoading(false);
    }
    if (outcome.kind === 'ok') {
      await signInWithChosenPasskey(outcome.value);
      return;
    }
    if (outcome.kind === 'error') {
      passkeyBackToMain();
      showFailure(describePasskeySignInError(outcome.error, 'choose').message);
      return;
    }
    if (outcome.kind === 'not_shown' && !immediateSupported.current) {
      offerPasskeyTap(PASSKEY_SIGN_IN_COPY.showDevicePasskeys, 'discoverable', () => pickFromDevice(options));
      return;
    }
    const noneHere = outcome.kind === 'not_shown';
    if (options.thenQr) {
      // Only browsers that honour `hints` can open the QR code directly; elsewhere the same list would
      // just open again, so say where the QR option is in their own window instead.
      if (!supportsCredentialHints()) {
        passkeyBackToMain(PASSKEY_SIGN_IN_COPY.qrInPasskeyWindow);
        return;
      }
      await passkeyGap(noneHere ? 0 : Date.now());
      await pickFromOtherDevice();
      return;
    }
    passkeyBackToMain(noneHere ? options.emptyNote ?? null : null);
  };

  /** A passkey on a phone or tablet (the QR code). A pick signs in; cancelled: back to the sign-in screen. */
  const pickFromOtherDevice = async () => {
    passkeyBackToMain();
    setLoading(true);
    let outcome;
    try {
      outcome = await runPasskeyPrompt(() => choosePasskeyAccount(remembered, { mode: 'hybrid' }));
    } finally {
      setLoading(false);
    }
    if (outcome.kind === 'ok') {
      await signInWithChosenPasskey(outcome.value);
      return;
    }
    if (outcome.kind === 'error') {
      showFailure(describePasskeySignInError(outcome.error, 'choose').message);
      return;
    }
    if (outcome.kind === 'not_shown') {
      offerPasskeyTap(PASSKEY_SIGN_IN_COPY.usePhoneOrTablet, 'discoverable', pickFromOtherDevice);
    }
  };

  /**
   * A passkey picked from a list: find its account (remembered, else the backend), then sign in to it
   * straight away. Cognito needs the account before it issues its challenge, so the browser asks once
   * more, for that one passkey only. Only if the browser won't open that second prompt by itself is a
   * "Confirm with your passkey" tap shown.
   */
  const signInWithChosenPasskey = async (choice: PasskeyChoice) => {
    const chosenAt = Date.now();
    setLoading(true);
    let found;
    try {
      found = await findPasskeyAccount(choice);
    } finally {
      setLoading(false);
    }
    if (found.kind === 'deleted') {
      void signalUnknownPasskeyCredential(choice.credentialId);
      passkeyBackToMain();
      showFailure(PASSKEY_SIGN_IN_COPY.deletedAccount);
      return;
    }
    if (found.kind === 'unknown') {
      setIdentifierMode('phone');
      passkeyBackToMain(PASSKEY_SIGN_IN_COPY.unknownAccount);
      return;
    }
    if (found.kind === 'error') {
      passkeyBackToMain();
      showFailure(found.message);
      return;
    }
    await passkeyGap(chosenAt);
    await confirmChosenPasskey(found.target, choice.credentialId);
  };

  const confirmChosenPasskey = async (target: PasskeySignInTarget, credentialId: string | null) => {
    setPasskeyAction(null);
    setPasskeyNote(null);
    setLoading(true);
    let outcome;
    try {
      outcome = await runPasskeyPrompt(() =>
        withCredentialRequest(restrictToCredential(credentialId), () => getCognitoAuth().loginWithPasskey(target.username))
      );
    } finally {
      setLoading(false);
    }
    if (outcome.kind === 'ok') {
      if (!isSignedInStep(outcome.value)) {
        showFailure(PASSKEY_SIGN_IN_COPY.noPasskey);
        return;
      }
      if (target.sub) {
        recordSignIn({
          username: target.username,
          sub: target.sub,
          hasPasskey: true,
          passkeyUserHandle: target.userHandle ?? undefined,
        });
      }
      setAuthenticated(true);
      navigate('/auth/setup', { replace: true });
      return;
    }
    if (outcome.kind === 'not_shown') {
      offerPasskeyTap(PASSKEY_SIGN_IN_COPY.confirmWithPasskey, 'discoverable', () =>
        confirmChosenPasskey(target, credentialId)
      );
      return;
    }
    if (outcome.kind === 'cancelled') {
      passkeyBackToMain();
      return;
    }
    if (showRestricted(outcome.error)) return;
    const failure = describePasskeySignInError(outcome.error);
    showFailure(failure.message);
    if (failure.kind === 'not_found' && target.account) setForgetOffer(target.account);
  };

  /** Under "Use a Passkey": who it's for, as typed (or any passkey here when nothing is). */
  const passkeyFor = (() => {
    const typed = typedPasskeyIdentifier();
    if (typed.kind === 'identifier') return displayIdentifier(typed.value);
    return typed.kind === 'empty' ? PASSKEY_SIGN_IN_COPY.anyPasskey : null;
  })();

  /**
   * Passkey sign-in for a remembered account ("Continue as …"): one Cognito WEB_AUTHN prompt. A failure
   * is shown, and every other sign-in method stays available; a cancel says no passkey was used.
   */
  const signInWithPasskeyAs = async (username: string, options: { account?: RememberedAccount } = {}) => {
    setError(null);
    setForgetOffer(null);
    setPasskeyNote(null);
    setLoading(true);
    try {
      const response = await getCognitoAuth().loginWithPasskey(username);
      if (isSignedInStep(response)) {
        setAuthenticated(true);
        navigate('/auth/setup', { replace: true });
        return;
      }
      setError(PASSKEY_SIGN_IN_COPY.noPasskey);
    } catch (err) {
      if (showRestricted(err)) return;
      const failure = describePasskeySignInError(err);
      setError(failure.message);
      if (failure.kind === 'not_found' && options.account) setForgetOffer(options.account);
      // The account is being deleted (from another device): this browser keeps nothing of it.
      if (options.account && accountDeletingMessage(err)) {
        const { sub } = options.account;
        void clearDeletedAccountLocalData({ sub }).then(() => setRemembered(loadRememberedAccounts()));
      }
      if (failure.kind !== 'cancelled') showToast(failure.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  /**
   * The trash icon on "Continue as …": hides the shortcut only. The account's passkey still works
   * everywhere else on this screen. An account Cognito says is gone (`deleted`) is removed instead.
   */
  const forgetAccount = (account: RememberedAccount, options: { deleted?: boolean } = {}) => {
    setRemembered(options.deleted ? forgetRememberedAccount(account.sub) : hideRememberedAccount(account.sub));
    if (forgetOffer?.sub === account.sub) {
      setForgetOffer(null);
      setError(null);
    }
    showToast(
      options.deleted
        ? `${accountLabel(account)} won\u2019t be suggested on this browser any more.`
        : `${accountLabel(account)} won\u2019t be shown here any more. Its passkey still works.`,
      'info'
    );
  };

  /**
   * One remembered account: "Continue as <name>" (one passkey prompt) with a trash icon beside it that
   * hides the shortcut ("Forget … on this browser" on hover).
   */
  const renderRememberedAccount = (account: RememberedAccount, primary: boolean) => {
    const label = accountLabel(account);
    const forgetLabel = `Forget ${label} on this browser`;
    return (
      <div className="flex items-stretch gap-2">
        <button
          type="button"
          onClick={() => {
            setPasskeyAction(null);
            void signInWithPasskeyAs(account.username, { account });
          }}
          disabled={loading}
          {...trackProps(UiElement.LOGIN_PASSKEY, { value: 'remembered' })}
          className={`min-w-0 flex-1 px-4 rounded flex items-center gap-3 text-left transition-opacity disabled:opacity-50 disabled:cursor-not-allowed ${
            primary
              ? 'py-4 bg-accent text-white hover:opacity-90'
              : 'py-3 border border-border text-text hover:bg-surface-hover'
          }`}
        >
          <Fingerprint className={`w-5 h-5 shrink-0 ${primary ? '' : 'text-accent'}`} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-black uppercase tracking-[0.2em] truncate">
              Continue as {label}
            </span>
            {account.displayName && account.maskedPhone && (
              <span className="block text-[11px] opacity-80 font-mono">{account.maskedPhone}</span>
            )}
          </span>
        </button>
        <button
          type="button"
          onClick={() => forgetAccount(account)}
          disabled={loading}
          aria-label={forgetLabel}
          title={forgetLabel}
          {...trackProps(UiElement.LOGIN_REMEMBERED_ACCOUNT_FORGET)}
          className="w-12 shrink-0 rounded border border-border flex items-center justify-center text-text-secondary hover:text-red-700 hover:border-red-200 hover:bg-red-50 transition-colors disabled:opacity-40"
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    );
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || resendLoading || !submittedIdentifier || codeLockFor(submittedIdentifier)) return;
    setError(null);
    setResendLoading(true);
    try {
      const cognitoAuth = getCognitoAuth();
      await cognitoAuth.requestOtp(submittedIdentifier);
      setCode('');
      setSecretForcedPassword(false);
      setCodeSessionLive(true);
      setResendCooldown(60);
      showToast(`Verification code sent to your ${identifierLabel}!`, 'info');
    } catch (err: any) {
      console.error('Resend OTP error details:', err, JSON.stringify(err));
      const message = codeRequestFailureMessage(err, 'Failed to resend verification code. Please try again.');
      lockCodeRequests(err, submittedIdentifier);
      setError(message);
      showToast(message, 'error');
    } finally {
      setResendLoading(false);
    }
  };

  /** "Wrong number?": back to the first step with the number or email kept, to fix it. */
  const editIdentifier = async () => {
    try {
      await getCognitoAuth().logout();
    } catch {
      // Ignore if not logged in or during partial auth
    }
    pendingPasswordSave.current = null;
    setStep('IDENTIFIER');
    setCode('');
    setPassword('');
    setError(null);
    setResendCooldown(0);
  };

  const resetToIdentifier = async () => {
    try {
      await getCognitoAuth().logout();
    } catch {
      // Ignore if not logged in or during partial auth
    }
    pendingPasswordSave.current = null;
    setStep('IDENTIFIER');
    setIdentifier('');
    setPhone({ e164: '', isValid: false, isEmpty: true });
    setSubmittedIdentifier('');
    setPhoneTouched(false);
    setPassword('');
    setCode('');
    setConfirmPassword('');
    setError(null);
    setResendCooldown(0);
  };

  return (
    <div className="min-h-dvh bg-bg flex flex-col">
      <Seo {...ROUTE_SEO['/login']} path="/login" />
      <SiteHeader />
      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-md"
        >
          <div className="text-center mb-8 sm:mb-12 space-y-4">
            {/* The first step has no visible heading by design; this names the page for screen
                readers and search engines without changing the layout. */}
            {step === 'IDENTIFIER' && <h1 className="sr-only">Sign in to OneHook</h1>}
            {step !== 'IDENTIFIER' && (
              <h1 className="text-3xl sm:text-4xl font-serif italic uppercase tracking-tighter">
                {step === 'SET_PASSWORD'
                  ? 'Set a Password'
                  : codeAcceptsPassword
                    ? SIGN_IN_COPY.codeOrPasswordHeading
                    : 'Verify It\u2019s You'}
              </h1>
            )}
            <p className="text-sm opacity-60 italic">
              {step === 'IDENTIFIER'
                ? SIGN_IN_COPY.intro[identifierMode]
                : step === 'SET_PASSWORD'
                  ? `Enter the code sent to your ${identifierLabel}, then choose a password`
                  : codeAcceptsPassword
                    ? SIGN_IN_COPY.codeOrPasswordSubtitle(submittedIdentifier)
                    : `Enter the code sent to your ${identifierLabel}`}
            </p>
          </div>

          {/* One form per step (keyed by step), each with its own submit button: password managers
              (Safari / iCloud Keychain, Chrome, Edge) offer to save on a form's submission, and see
              the form go away once the step succeeds. */}
          <form
            key={step}
            onSubmit={
              step === 'IDENTIFIER'
                ? handleIdentifierSubmit
                : step === 'OTP'
                  ? handleCodeSubmit
                  : handleSetPassword
            }
            className="space-y-6 bg-white border border-border p-5 sm:p-10 shadow-sm"
          >
            {signedOutNotice && step === 'IDENTIFIER' && (
              <p
                role="status"
                data-testid="signed-out-notice"
                className="p-4 bg-surface-hover border border-border rounded text-sm text-text text-center"
              >
                {signedOutNotice}
              </p>
            )}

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

            {forgetOffer && step === 'IDENTIFIER' && (
              <button
                type="button"
                onClick={() => forgetAccount(forgetOffer, { deleted: true })}
                disabled={loading}
                {...trackProps(UiElement.LOGIN_REMEMBERED_ACCOUNT_FORGET)}
                className="w-full py-3 border border-red-200 text-red-700 text-xs font-bold uppercase tracking-[0.2em] rounded hover:bg-red-50 transition-colors disabled:opacity-50"
              >
                Forget this account on this browser
              </button>
            )}

            {step === 'IDENTIFIER' ? (
              <>
                {passkeyAction && (
                  <div className="space-y-2" data-testid="passkey-step">
                    <button
                      type="button"
                      autoFocus
                      onClick={passkeyAction.run}
                      disabled={loading}
                      {...trackProps(UiElement.LOGIN_PASSKEY, { value: passkeyAction.value })}
                      className="w-full px-4 py-4 rounded flex items-center gap-3 text-left bg-accent text-white hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Fingerprint className="w-5 h-5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1 text-xs font-black uppercase tracking-[0.2em] break-words">
                        {passkeyAction.label}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => passkeyBackToMain()}
                      {...trackProps(UiElement.LOGIN_CLOSE)}
                      className="w-full text-center text-xs font-bold underline opacity-70 hover:opacity-100"
                    >
                      {PASSKEY_SIGN_IN_COPY.back}
                    </button>
                  </div>
                )}

                {/* Passkeys can't run on localhost (lib/local-dev.ts), so the shortcut is not offered there. */}
                {!localDev && lastUsedAccount && (
                  <div className="space-y-3" data-testid="remembered-accounts">
                    {renderRememberedAccount(lastUsedAccount, true)}
                    {otherAccounts.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowOtherAccounts((open) => !open)}
                          disabled={loading}
                          aria-expanded={showOtherAccounts}
                          aria-controls="other-remembered-accounts"
                          {...trackProps(UiElement.LOGIN_REMEMBERED_ACCOUNT_SWITCH)}
                          className="w-full text-center text-[11px] font-bold uppercase tracking-[0.25em] opacity-60 hover:opacity-100 transition-opacity inline-flex items-center justify-center gap-1"
                        >
                          Other accounts ({otherAccounts.length})
                          <ChevronDown
                            className={`w-3 h-3 transition-transform ${showOtherAccounts ? 'rotate-180' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                        {showOtherAccounts && (
                          <ul id="other-remembered-accounts" aria-label="Other accounts on this browser" className="space-y-2">
                            {otherAccounts.map((account) => (
                              <li key={account.sub}>{renderRememberedAccount(account, false)}</li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                    <div className="flex items-center gap-3 sm:gap-4">
                      <div className="flex-1 border-t border-border" />
                      <span className="text-[11px] sm:text-xs opacity-30 font-mono text-center">OR SIGN IN ANOTHER WAY</span>
                      <div className="flex-1 border-t border-border" />
                    </div>
                  </div>
                )}

                {passkeyNote && (
                  <p role="status" className="text-center text-xs text-text-secondary">
                    {passkeyNote}
                  </p>
                )}

                {identifierMode === 'phone' ? (
                  // Keyed so a picked saved number remounts it, seeded from `initialE164`.
                  <React.Fragment key={phoneSeed}>
                    <PhoneNumberInput
                      label="Phone number"
                      initialE164={phone.e164 || undefined}
                      onChange={setPhone}
                      disabled={loading}
                      showError={phoneTouched}
                      autoFocus
                      name="username"
                    />
                  </React.Fragment>
                ) : identifierMode === 'username' ? (
                  <div className="space-y-2">
                    <label
                      htmlFor="identifier"
                      className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                    >
                      Username
                    </label>
                    <input
                      ref={identifierInputRef}
                      id="identifier"
                      name="username"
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
                      ref={identifierInputRef}
                      id="identifier"
                      name="username"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="you@example.com"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      disabled={loading}
                      className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                    />
                  </div>
                )}

                {/* Identifiers with a password saved in this browser, for the selected tab only; none,
                    no row (the browser's own autocomplete on the box still offers its entries). */}
                {savedSuggestions.length > 0 && (
                  <div
                    role="group"
                    aria-label={SIGN_IN_COPY.savedIdentifiersLabel}
                    data-testid="saved-identifiers"
                    className="flex flex-wrap items-center justify-center gap-2"
                  >
                    {savedSuggestions.map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => fillIdentifier(identifierMode, id)}
                        disabled={loading}
                        {...trackProps(UiElement.LOGIN_SAVED_IDENTIFIER)}
                        className="max-w-full truncate px-3 py-1.5 text-xs font-semibold rounded-full border border-border hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {displayIdentifier(id)}
                      </button>
                    ))}
                    {canGetSavedPassword() && (
                      <button
                        type="button"
                        onClick={() => void handleSavedPasswordChip()}
                        disabled={loading}
                        {...trackProps(UiElement.LOGIN_SAVED_PASSWORD)}
                        className="px-3 py-1.5 text-xs font-semibold rounded-full border border-border hover:bg-surface-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
                      >
                        <KeyRound className="w-3 h-3 text-accent" aria-hidden="true" />
                        <span>{SIGN_IN_COPY.savedPasswordsChip}</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2" role="group" aria-label="Sign in with">
                  {IDENTIFIER_MODES.map(({ mode, label }) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        // Email and username share the text box; don't carry one into the other.
                        if (mode !== 'phone' && identifierMode !== 'phone') setIdentifier('');
                        setIdentifierMode(mode);
                        setError(null);
                        setPasskeyNote(null);
                        setPasskeyAction(null);
                      }}
                      disabled={identifierMode === mode}
                      aria-pressed={identifierMode === mode}
                      {...trackProps(UiElement.LOGIN_IDENTIFIER_MODE, { value: mode })}
                      className={`px-2.5 sm:px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.15em] sm:tracking-[0.2em] rounded border transition-opacity ${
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
                      name="password"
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
                    (usePassword && !password.trim()) ||
                    Boolean(signInLock)
                  }
                  {...trackProps(UiElement.LOGIN_SUBMIT, { value: usePassword ? 'password' : 'sign_in' })}
                  className="w-full py-3.5 sm:py-4 px-4 bg-accent text-white text-xs font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {loading ? (
                    <>
                      <Loader className="w-4 h-4 animate-spin" />
                      <span>Signing in...</span>
                    </>
                  ) : signInLock ? (
                    <span>{lockedLabel('Sign in', signInLock)}</span>
                  ) : (
                    <span>Sign in</span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleForgotPassword}
                  disabled={loading}
                  {...trackProps(UiElement.LOGIN_FORGOT_PASSWORD)}
                  className="w-full text-center text-[11px] font-bold uppercase tracking-[0.16em] sm:tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity"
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
                  className="w-full py-3 px-4 border border-border text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors"
                >
                  Redeem Invite Code
                </button>

                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading}
                  {...trackProps(UiElement.LOGIN_GOOGLE)}
                  className="w-full py-3 px-4 border border-blue-500 text-blue-500 text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:bg-blue-50 transition-colors flex items-center justify-center gap-2"
                >
                  <GoogleIcon className="w-4 h-4 shrink-0" /> Sign in with Google
                </button>

                {localDev ? (
                  <LocalUnavailableButton
                    feature="apple"
                    className="w-full py-3 px-4 border border-black text-black text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded flex items-center justify-center gap-2"
                  >
                    <AppleIcon className="w-4 h-4 shrink-0" /> Sign in with Apple
                  </LocalUnavailableButton>
                ) : (
                  <button
                    type="button"
                    onClick={handleAppleSignIn}
                    disabled={loading}
                    {...trackProps(UiElement.LOGIN_APPLE)}
                    className="w-full py-3 px-4 border border-black text-black text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:bg-gray-100 transition-colors flex items-center justify-center gap-2"
                  >
                    <AppleIcon className="w-4 h-4 shrink-0" /> Sign in with Apple
                  </button>
                )}

                {localDev ? (
                  <LocalUnavailableButton
                    feature="passkey"
                    className="w-full py-3 px-4 border border-border text-text text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded flex items-center justify-center gap-2"
                  >
                    <Fingerprint className="w-4 h-4 text-accent shrink-0" /> Use a Passkey
                  </LocalUnavailableButton>
                ) : (
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => void handlePasskeySignIn()}
                      disabled={loading}
                      aria-describedby={passkeyFor ? 'passkey-for' : undefined}
                      {...trackProps(UiElement.LOGIN_PASSKEY, {
                        value: typedPasskeyIdentifier().kind === 'empty' ? 'discoverable' : 'identifier',
                      })}
                      className="w-full py-3 px-4 border border-border text-text text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:bg-surface-hover transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <Fingerprint className="w-4 h-4 text-accent shrink-0" /> Use a Passkey
                    </button>
                    {passkeyFor && (
                      <p id="passkey-for" data-testid="passkey-for" className="text-center text-[11px] opacity-60 break-all">
                        {passkeyFor}
                      </p>
                    )}
                  </div>
                )}

                {localDev ? (
                  <LocalUnavailableButton
                    feature="passkey"
                    className="w-full py-3 px-4 border border-border text-text text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded flex items-center justify-center gap-2"
                  >
                    <Fingerprint className="w-4 h-4 text-accent shrink-0" /> Use a different passkey
                  </LocalUnavailableButton>
                ) : (
                  <div className="space-y-1">
                    <button
                      type="button"
                      onClick={() => void pickFromDevice({ thenQr: true })}
                      disabled={loading}
                      aria-describedby="different-passkey-hint"
                      {...trackProps(UiElement.LOGIN_PASSKEY, { value: 'discoverable' })}
                      className="w-full py-3 px-4 border border-border text-text text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:bg-surface-hover transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <Fingerprint className="w-4 h-4 text-accent shrink-0" /> Use a different passkey
                    </button>
                    <p id="different-passkey-hint" className="text-center text-[11px] opacity-50">
                      {PASSKEY_SIGN_IN_COPY.twoPrompts}
                    </p>
                  </div>
                )}
              </>
            ) : step === 'OTP' ? (
              <>
                {/* The password in "Code or password" is saved to / filled from this account. */}
                {codeAcceptsPassword && (
                  <AutofillUsernameField id="code-username" value={submittedIdentifier} />
                )}
                {codeAcceptsPassword && (
                  <div className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-center" data-testid="sent-to-row">
                    <span className="text-sm font-bold break-all">{SIGN_IN_COPY.sentTo(submittedIdentifier)}</span>
                    <button
                      type="button"
                      onClick={() => void editIdentifier()}
                      disabled={loading || resendLoading}
                      {...trackProps(UiElement.LOGIN_CHANGE_IDENTIFIER)}
                      className="text-xs font-bold underline opacity-70 hover:opacity-100 disabled:opacity-40"
                    >
                      {SIGN_IN_COPY.wrongIdentifier(submittedIdentifier)}
                    </button>
                  </div>
                )}
                <div className="space-y-2">
                  <label
                    htmlFor="code"
                    className="block text-center text-xs font-bold uppercase tracking-widest opacity-60"
                  >
                    {codeAcceptsPassword ? SIGN_IN_COPY.codeOrPasswordLabel : 'Verification Code'}
                  </label>
                  {/* Not a numeric-only box: it also takes a password. Shown while it holds a code,
                      masked once it holds anything else; its autocomplete follows, so password
                      managers offer the texted code while it is empty or digits, and fill or save
                      the password once it holds one. */}
                  <input
                    ref={secretInputRef}
                    id="code"
                    name={secretMasked ? 'password' : 'code'}
                    type={secretMasked ? 'password' : 'text'}
                    autoComplete={secretMasked ? 'current-password' : 'one-time-code'}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder={codeAcceptsPassword ? '' : '000000'}
                    value={code}
                    onChange={(e) => {
                      secretSelection.current = [e.target.selectionStart, e.target.selectionEnd];
                      setSecretForcedPassword(false);
                      setCode(e.target.value);
                    }}
                    disabled={loading || resendLoading}
                    className="w-full px-4 py-3 border border-border rounded focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent placeholder:opacity-30 disabled:opacity-50 disabled:cursor-not-allowed transition-all text-center tracking-widest text-lg"
                  />
                  {submittedIdentifier && !codeAcceptsPassword && (
                    <p className="text-center text-xs opacity-40 italic">
                      Sent to {submittedIdentifier}
                    </p>
                  )}
                </div>

                {codeAcceptsPassword && (
                  <button
                    type="button"
                    onClick={() => void handleUseSavedPassword()}
                    disabled={loading || resendLoading}
                    {...trackProps(UiElement.LOGIN_SAVED_PASSWORD)}
                    className="w-full text-center text-[11px] font-bold uppercase tracking-[0.18em] sm:tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <KeyRound className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>{SIGN_IN_COPY.useSavedPassword}</span>
                  </button>
                )}

                <button
                  type="submit"
                  onClick={unmaskCodeBeforeSubmit}
                  disabled={loading || resendLoading || !code.trim()}
                  {...trackProps(UiElement.LOGIN_SUBMIT, {
                    value:
                      codeAcceptsPassword && classifySignInSecret(code).kind === 'password' ? 'password' : 'verify_otp',
                  })}
                  className="w-full py-3.5 sm:py-4 px-4 bg-accent text-white text-xs font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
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
                  disabled={loading || resendLoading || resendCooldown > 0 || Boolean(resendLock)}
                  {...trackProps(UiElement.LOGIN_RESEND_CODE)}
                  className="w-full text-center text-[11px] font-bold uppercase tracking-[0.18em] sm:tracking-[0.25em] opacity-50 hover:opacity-100 transition-opacity disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {resendLoading ? (
                    <>
                      <Loader className="w-3 h-3 animate-spin" />
                      <span>Sending new code...</span>
                    </>
                  ) : resendLock ? (
                    <span>{lockedLabel('Resend code', resendLock)}</span>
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
                  className="w-full py-3 px-4 border border-border text-xs font-bold uppercase tracking-[0.18em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors disabled:opacity-50"
                >
                  Use a different account
                </button>
              </>
            ) : (
              <>
                {/* The new password is saved to this account. */}
                <AutofillUsernameField id="reset-username" value={submittedIdentifier} />
                {/* Says no more than Cognito does: a number that can't receive codes gets nothing. */}
                {submittedIdentifier.startsWith('+') && (
                  <div className="text-center space-y-1" data-testid="reset-number">
                    <p className="text-sm font-bold break-all">{displayIdentifier(submittedIdentifier)}</p>
                    <p className="text-xs opacity-60">{SMS_CODE_COPY.resetIndiaOnly}</p>
                    <p role="status" className="text-xs opacity-60">
                      {SMS_CODE_COPY.resetMaybeSent}
                    </p>
                  </div>
                )}
                <div className="space-y-2">
                  <label
                    htmlFor="reset-code"
                    className="block text-xs font-bold uppercase tracking-widest opacity-60"
                  >
                    Verification Code
                  </label>
                  <input
                    id="reset-code"
                    name="code"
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
                    name="new-password"
                    {...NEW_PASSWORD_AUTOFILL}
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
                    name="confirm-password"
                    {...NEW_PASSWORD_AUTOFILL}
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
                  className="w-full py-3.5 sm:py-4 px-4 bg-accent text-white text-xs font-black uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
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
                  className="w-full py-3 px-4 border border-border text-xs font-bold uppercase tracking-[0.2em] sm:tracking-[0.3em] rounded hover:bg-bg transition-colors"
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
