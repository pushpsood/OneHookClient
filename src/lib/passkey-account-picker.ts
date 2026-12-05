/**
 * "Use a different passkey": find out which account a passkey belongs to without the member typing
 * anything.
 *
 * Cognito's passkey sign-in needs a username first, so this runs a discoverable WebAuthn assertion
 * (empty `allowCredentials`) whose only purpose is to let the member pick a passkey; its `userHandle`
 * names the account (see {@link resolvePasskeyAccount}). The assertion is NOT a sign-in: its challenge
 * is random, and its signature is never sent anywhere. The real, Cognito-verified sign-in is a second
 * prompt (`loginWithPasskey(username)`).
 */
import {
  resolvePasskeyAccount,
  userHandleToBase64Url,
  type PasskeyAccountResolution,
  type RememberedAccount,
} from './remembered-accounts';

/** OneHook's Cognito passkeys belong to this relying party on every stage (see local-dev.ts). */
export const PASSKEY_RP_ID = 'onehook.club';

export class PasskeyPickerUnavailableError extends Error {
  constructor() {
    super('This browser can’t use passkeys.');
    this.name = 'PasskeyPickerUnavailableError';
  }
}

interface PickerDeps {
  credentials?: Pick<CredentialsContainer, 'get'>;
  randomBytes?: (length: number) => Uint8Array;
}

const defaultRandom = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));

/**
 * Asks the member to choose a passkey and resolves the account it belongs to. Throws the browser's
 * error (e.g. NotAllowedError when they cancel) and {@link PasskeyPickerUnavailableError} when the
 * browser has no WebAuthn.
 */
export async function choosePasskeyAccount(
  remembered: readonly RememberedAccount[],
  deps: PickerDeps = {}
): Promise<PasskeyAccountResolution> {
  const credentials =
    deps.credentials ?? (typeof navigator !== 'undefined' ? navigator.credentials : undefined);
  if (!credentials?.get) throw new PasskeyPickerUnavailableError();

  const challenge = (deps.randomBytes ?? defaultRandom)(32);
  const assertion = (await credentials.get({
    publicKey: {
      challenge: challenge as unknown as ArrayBuffer,
      rpId: PASSKEY_RP_ID,
      userVerification: 'required',
      allowCredentials: [],
    },
  })) as PublicKeyCredential | null;

  const userHandle = (assertion?.response as AuthenticatorAssertionResponse | undefined)?.userHandle;
  // Only the user handle is read; the signature and authenticator data are discarded here.
  return resolvePasskeyAccount(userHandle ? userHandleToBase64Url(userHandle) : null, remembered);
}

export const PASSKEY_SIGN_IN_COPY = {
  twoPrompts: 'You’ll confirm twice: once to choose the account, once to sign in.',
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
  const message = err instanceof Error ? err.message : '';
  if (err instanceof PasskeyPickerUnavailableError) return { kind: 'unavailable', message: err.message };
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
  return { kind: 'error', message: message || PASSKEY_SIGN_IN_COPY.failed };
}
