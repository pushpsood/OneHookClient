/**
 * "Use a different passkey" (and "Use a Passkey" with nothing typed): find out which account a
 * passkey belongs to without the member typing anything.
 *
 * Cognito's passkey sign-in needs the account's Cognito username first, so this runs a discoverable
 * WebAuthn assertion (empty `allowCredentials`) whose only purpose is to let the member pick a
 * passkey; its `userHandle` is the account's `sub` as UTF-8 text (see {@link resolvePasskeyAccount}),
 * which a remembered account or `POST /identity/auth/passkey-account` maps to the username
 * ({@link findPasskeyAccount}). The assertion is NOT a sign-in: its challenge is random, and its
 * signature is never sent anywhere. The real, Cognito-verified sign-in is a second prompt
 * (`loginWithPasskey(username)`), started by a tap on "Continue as … with your passkey".
 */
import { IdentityApi } from '../api/identity';
import { withCredentialRequest } from './passkey-immediate';
import { errorMessage, errorStatus } from './api-errors';
import { signInRefusalMessage } from './existing-account';
import {
  resolvePasskeyAccount,
  userHandleToBase64Url,
  type PasskeyAccountResolution,
  type RememberedAccount,
} from './remembered-accounts';

/** OneHook's Cognito passkeys belong to this relying party on every stage (see local-dev.ts). */
export const PASSKEY_RP_ID = 'onehook.club';

/**
 * The least time between the account-choosing prompt ending and the sign-in prompt starting: some
 * browsers drop a WebAuthn request that starts while the previous sheet is still closing.
 */
export const PASSKEY_PROMPT_GAP_MS = 600;

export class PasskeyPickerUnavailableError extends Error {
  constructor() {
    super('This browser can’t use passkeys.');
    this.name = 'PasskeyPickerUnavailableError';
  }
}

interface PickerDeps {
  credentials?: Pick<CredentialsContainer, 'get'>;
  randomBytes?: (length: number) => Uint8Array;
  /**
   * `device`: the passkeys on this device. With `immediate` (Chrome's Immediate UI mode) the browser
   * shows nothing and rejects at once when there are none, instead of jumping to its QR code.
   * `hybrid`: straight to a phone or tablet (the QR code), via the `hints` option (Chrome 128+,
   * Safari 18+; other browsers show their normal sheet, which also offers another device).
   */
  mode?: 'device' | 'hybrid';
  immediate?: boolean;
}

const defaultRandom = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));

/** The chosen passkey: which account it names, its user handle and credential id (both base64url). */
export type PasskeyChoice = PasskeyAccountResolution & {
  userHandle: string | null;
  credentialId: string | null;
};

/**
 * Asks the member to choose a passkey and resolves the account it belongs to. Throws the browser's
 * error (e.g. NotAllowedError when they cancel) and {@link PasskeyPickerUnavailableError} when the
 * browser has no WebAuthn.
 */
export async function choosePasskeyAccount(
  remembered: readonly RememberedAccount[],
  deps: PickerDeps = {}
): Promise<PasskeyChoice> {
  const credentials =
    deps.credentials ?? (typeof navigator !== 'undefined' ? navigator.credentials : undefined);
  if (!credentials?.get) throw new PasskeyPickerUnavailableError();

  const challenge = (deps.randomBytes ?? defaultRandom)(32);
  const publicKey: PublicKeyCredentialRequestOptions & { hints?: string[] } = {
    challenge: challenge as unknown as ArrayBuffer,
    rpId: PASSKEY_RP_ID,
    userVerification: 'required',
  };
  // Chrome rejects an immediate request that lists allowCredentials, even an empty list.
  if (!(deps.mode === 'device' && deps.immediate)) publicKey.allowCredentials = [];
  if (deps.mode === 'hybrid') publicKey.hints = ['hybrid'];
  const request = (
    deps.mode === 'device' && deps.immediate ? { publicKey, uiMode: 'immediate' } : { publicKey }
  ) as CredentialRequestOptions;
  const assertion = (await credentials.get(request)) as PublicKeyCredential | null;

  // Only the user handle and credential id are read; the signature and authenticator data are
  // discarded here.
  const rawHandle = (assertion?.response as AuthenticatorAssertionResponse | undefined)?.userHandle;
  const userHandle = rawHandle ? userHandleToBase64Url(rawHandle) : null;
  const credentialId = assertion?.rawId ? userHandleToBase64Url(assertion.rawId) : null;
  return { ...resolvePasskeyAccount(userHandle, remembered), userHandle, credentialId };
}

/** The account a chosen passkey signs in to, for "Continue as <label> with your passkey". */
export interface PasskeySignInTarget {
  /** Cognito username, the USERNAME for the passkey sign-in. */
  username: string;
  /** The account id (`sub`), when known. */
  sub: string | null;
  /** The remembered account's masked phone (or name); empty for an account this browser doesn't know. */
  label: string;
  account?: RememberedAccount;
  /** The passkey's WebAuthn user handle (base64url). */
  userHandle: string | null;
}

export type PasskeyAccountLookup =
  | { kind: 'found'; target: PasskeySignInTarget }
  /** No account has this passkey's `sub` any more (404): the account was deleted. */
  | { kind: 'deleted' }
  /** The passkey carries no OneHook account id. */
  | { kind: 'unknown' }
  | { kind: 'error'; message: string };

type ResolveAccount = (userHandle: string) => Promise<{ signInUsername?: string | null }>;

/**
 * The Cognito username for a chosen passkey: a remembered account's (no network call), else
 * `POST /identity/auth/passkey-account` with the decoded `sub`. Never throws.
 */
export async function findPasskeyAccount(
  choice: PasskeyChoice,
  resolveAccount: ResolveAccount = (userHandle) => IdentityApi.resolvePasskeyAccount(userHandle)
): Promise<PasskeyAccountLookup> {
  if (choice.kind === 'remembered') {
    const { account } = choice;
    return {
      kind: 'found',
      target: {
        username: choice.username,
        sub: account.sub,
        label: account.maskedPhone ?? account.displayName ?? choice.username,
        account,
        userHandle: choice.userHandle,
      },
    };
  }
  if (choice.kind === 'unknown') return { kind: 'unknown' };
  try {
    const response = await resolveAccount(choice.sub);
    const username = typeof response?.signInUsername === 'string' ? response.signInUsername.trim() : '';
    if (!username) return { kind: 'error', message: PASSKEY_SIGN_IN_COPY.lookupFailed };
    return {
      kind: 'found',
      // The Cognito username is an opaque id, never shown: an account this browser doesn't know has no label.
      target: { username, sub: choice.sub, label: '', userHandle: choice.userHandle },
    };
  } catch (err) {
    if (errorStatus(err) === 404) return { kind: 'deleted' };
    return { kind: 'error', message: signInRefusalMessage(err) ?? errorMessage(err, PASSKEY_SIGN_IN_COPY.lookupFailed) };
  }
}

/**
 * How a passkey prompt ended. `not_shown`: the browser refused before showing anything (Safari wants a
 * fresh tap; Chrome's immediate mode found no passkey). Told apart from a cancel by how fast the
 * NotAllowedError came back: no person cancels a sheet within {@link PASSKEY_NOT_SHOWN_MS}.
 */
export type PasskeyPromptOutcome<T> =
  | { kind: 'ok'; value: T }
  | { kind: 'cancelled' }
  | { kind: 'not_shown' }
  | { kind: 'error'; error: unknown };

export const PASSKEY_NOT_SHOWN_MS = 400;

export async function runPasskeyPrompt<T>(
  prompt: () => Promise<T>,
  now: () => number = () => Date.now()
): Promise<PasskeyPromptOutcome<T>> {
  // Timed from the browser prompt itself (`navigator.credentials.get`), not from the network calls
  // that may come before it (Amplify's InitiateAuth).
  let promptStarted: number | null = null;
  try {
    return {
      kind: 'ok',
      value: await withCredentialRequest((options) => {
        promptStarted = now();
        return options;
      }, prompt),
    };
  } catch (error) {
    const failure = describePasskeySignInError(error);
    if (failure.kind !== 'cancelled') return { kind: 'error', error };
    return promptStarted !== null && now() - promptStarted < PASSKEY_NOT_SHOWN_MS
      ? { kind: 'not_shown' }
      : { kind: 'cancelled' };
  }
}

export const PASSKEY_SIGN_IN_COPY = {
  twoPrompts: 'You’ll confirm twice: once to choose the account, once to sign in.',
  /** Under "Use a Passkey": who the passkey is for. */
  anyPasskey: 'Any passkey on this device',
  /** The typed account has no passkey here: the device's other OneHook passkeys are offered. */
  noPasskeyHere: (who: string) =>
    `No passkey for ${who} on this device. These are the OneHook passkeys saved here. Continue with one?`,
  /** In-page taps for a prompt the browser wouldn't open without one. */
  showDevicePasskeys: 'Show passkeys on this device',
  usePhoneOrTablet: 'Use a phone or tablet',
  /** Browsers that can't open the QR code directly (Safari, Firefox): where it is in their own window. */
  qrInPasskeyWindow:
    'To use a passkey on your phone or tablet, tap Use a Passkey and choose “Other options”, then your phone, for a QR code.',
  useTypedPasskey: (who: string) => `Use the passkey for ${who}`,
  confirmWithPasskey: 'Confirm with your passkey',
  back: 'Back',
  /** "Use a Passkey" for a typed identifier whose account Cognito offers no passkey for. */
  noPasskeyForAccount: 'No passkey for this account. Tap Sign in for a code, or use your password.',
  /** The chosen passkey's account id is unknown to the backend (404). */
  deletedAccount: 'This passkey belongs to a OneHook account that no longer exists. Sign in another way.',
  lookupFailed: 'We couldn’t find the account for this passkey. Try again, or sign in another way below.',
  /** The tap that starts the second (sign-in) prompt. */
  continueWithPasskey: (label: string) => (label ? `Continue as ${label} with your passkey` : 'Continue with your passkey'),
  unknownAccount:
    'We couldn’t tell which account this passkey belongs to. Enter your phone number, then tap Use a Passkey.',
  cancelled: 'No passkey was used. Try again, or sign in another way below.',
  pickerCancelled: 'No passkey was chosen. Try again, or sign in another way below.',
  rejected: 'That passkey wasn’t accepted. Try again, or sign in another way below.',
  notFound: 'This account no longer exists.',
  noPasskey:
    'This account can’t sign in with a passkey any more. Sign in another way below, then add a passkey in Account settings.',
  failed: 'Passkey sign-in failed. Try again, or sign in another way below.',
} as const;

export type PasskeySignInFailure = {
  kind: 'cancelled' | 'rejected' | 'not_found' | 'unavailable' | 'error';
  message: string;
};

function errorName(err: unknown): string {
  return err && typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : '';
}

/** What the member is told when a passkey sign-in (or the account-choosing prompt) fails. */
export function describePasskeySignInError(err: unknown, stage: 'choose' | 'sign_in' = 'sign_in'): PasskeySignInFailure {
  const name = errorName(err);
  // error-message-guard: matches the browser's / Cognito's text, never shown
  const message = err instanceof Error ? err.message : '';
  if (err instanceof PasskeyPickerUnavailableError) {
    return { kind: 'unavailable', message: errorMessage(err, PASSKEY_SIGN_IN_COPY.failed) };
  }
  // The account is being deleted (also a NotAuthorizedException: "User is disabled."), paused or banned.
  const refusal = signInRefusalMessage(err);
  if (refusal) return { kind: 'error', message: refusal };
  if (name === 'UserNotFoundException' || /User does not exist/i.test(message)) {
    return { kind: 'not_found', message: PASSKEY_SIGN_IN_COPY.notFound };
  }
  // Amplify reports the browser's NotAllowedError / AbortError as PasskeyAuthenticationCanceled /
  // PasskeyOperationAborted; NotAllowedError is also what a browser says when no passkey matched.
  if (/^(NotAllowedError|AbortError|PasskeyAuthenticationCanceled|PasskeyOperationAborted)$/.test(name)) {
    return {
      kind: 'cancelled',
      message: stage === 'choose' ? PASSKEY_SIGN_IN_COPY.pickerCancelled : PASSKEY_SIGN_IN_COPY.cancelled,
    };
  }
  if (name === 'NotAuthorizedException' || /^Passkey/.test(name)) {
    return { kind: 'rejected', message: PASSKEY_SIGN_IN_COPY.rejected };
  }
  return { kind: 'error', message: errorMessage(err, PASSKEY_SIGN_IN_COPY.failed) };
}
