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
