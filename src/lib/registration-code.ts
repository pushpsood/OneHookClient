/**
 * Why the verification code was refused: Identity's 400 `code` on RegisterPhone
 * (POST /identity/auth/register/phone). Any other failure still answers the generic
 * "Invalid registration state." with no code, and is shown as before.
 */
export type CodeRefusalReason = 'invalid' | 'expired' | 'attempts_exceeded';

const REFUSAL_CODES: Record<string, CodeRefusalReason> = {
  OTP_INVALID: 'invalid',
  OTP_EXPIRED: 'expired',
  OTP_ATTEMPTS_EXCEEDED: 'attempts_exceeded',
};

/** The reason for an error `code`, or null when the error is not about the code. */
export function codeRefusalReason(code: string | undefined): CodeRefusalReason | null {
  return (code && REFUSAL_CODES[code]) || null;
}

export interface CodeRefusal {
  message: string;
  /** The same code can be retyped (a typo); otherwise a new code is needed. */
  retype: boolean;
}

export function codeRefusal(reason: CodeRefusalReason): CodeRefusal {
  switch (reason) {
    case 'invalid':
      return { message: 'That code is incorrect.', retype: true };
    case 'expired':
      return { message: 'That code has expired. Request a new one.', retype: false };
    case 'attempts_exceeded':
      return { message: 'Too many attempts. Request a new code.', retype: false };
  }
}

/**
 * Why RegisterPhone could not finish AFTER the code was accepted: Identity's 409 `code`. The code is
 * only consumed when the account is created, so it stays valid for another try (until it expires).
 * `in_progress` is the exception: another registration of the number won, so the member signs in
 * instead ({@link REGISTRATION_SIGN_IN_INSTEAD}).
 */
export type RegistrationRefusalReason =
  | 'in_progress'
  | 'cleanup_in_progress'
  | 'number_not_released'
  | 'unavailable'
  | 'failed';

const REGISTRATION_REFUSAL_CODES: Record<string, RegistrationRefusalReason> = {
  REGISTRATION_IN_PROGRESS: 'in_progress',
  REGISTRATION_CLEANUP_IN_PROGRESS: 'cleanup_in_progress',
  NUMBER_NOT_RELEASED: 'number_not_released',
  REGISTRATION_UNAVAILABLE: 'unavailable',
  REGISTRATION_FAILED: 'failed',
};

/** The reason for a RegisterPhone 409 `code`, or null for any other error. */
export function registrationRefusalReason(code: string | undefined): RegistrationRefusalReason | null {
  return (code && REGISTRATION_REFUSAL_CODES[code]) || null;
}

export const REGISTRATION_REFUSAL_COPY: Record<RegistrationRefusalReason, string> = {
  in_progress: 'This number is already being registered. Sign in instead.',
  cleanup_in_progress: 'An earlier sign-up with this number is still being cleaned up. Try the same code again in a minute.',
  number_not_released: 'This number was moved off another account moments ago and isn\u2019t free yet. Try again in a few minutes.',
  unavailable: 'We can\u2019t create an account for this number right now. Contact support@onehook.club and we\u2019ll sort it out.',
  failed: 'We couldn\u2019t finish creating your account. Please try again.',
};

/** The refusals answered with a "Sign in" action instead of another try with the same code. */
export const REGISTRATION_SIGN_IN_INSTEAD: ReadonlySet<RegistrationRefusalReason> = new Set(['in_progress']);

/** The action shown with a {@link REGISTRATION_SIGN_IN_INSTEAD} refusal. */
export const REGISTRATION_SIGN_IN_LABEL = 'Sign in';
