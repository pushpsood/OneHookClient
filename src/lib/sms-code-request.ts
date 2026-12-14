/**
 * Why a verification code could not be sent, in plain words.
 *
 * Every code request reports the same reasons, in two shapes:
 *
 * - OneHook HTTP APIs (Identity RequestPhoneOtp, RequestPhoneUpdateOtp, any other code request) answer
 *   `{error, code, retryAt?}`: `SMS_COUNTRY_NOT_SUPPORTED` (400), `OTP_RATE_LIMITED` (429, `retryAt`
 *   epoch seconds) or `SMS_TEMPORARILY_UNAVAILABLE` (429, `retryAt`). A WAF block (prod) answers 429
 *   `{code: RATE_LIMITED}`;
 * - Cognito sign-in (the code request, through Amplify) carries the code in the Lambda trigger's
 *   message, whichever trigger refused: "VerifyAuthChallengeResponse failed with error
 *   OTP_RATE_LIMITED:1767268800." (or DefineAuthChallenge / CreateAuthChallenge). A Cognito WAF block
 *   surfaces as `ForbiddenException` / `WAFFilteredException` or a bare 403.
 *
 * Read defensively: an older SDK may not type `code` or `retryAt`, and Amplify may wrap the service
 * error (`underlyingError`, `cause`).
 */
import { errorCode, errorStatus } from './api-errors';
import { formatRetryTime } from './existing-account';

export type SmsCodeRefusalReason =
  | 'country_not_supported'
  | 'rate_limited'
  | 'temporarily_unavailable'
  | 'blocked';

export interface SmsCodeRefusal {
  reason: SmsCodeRefusalReason;
  message: string;
  /** Epoch seconds until which another request is refused (still ahead), when the server said. */
  retryAt?: number;
}

export const SMS_CODE_COPY = {
  countryNotSupported: 'We can only send codes to Indian (+91) numbers right now.',
  rateLimited: 'Too many codes for this number.',
  rateLimitedUntil: (time: string) => `Too many codes for this number. You can request another after ${time}.`,
  temporarilyUnavailable: 'We can\u2019t send codes right now.',
  temporarilyUnavailableUntil: (time: string) =>
    `We can\u2019t send codes right now. Please try again after ${time}.`,
  blocked: 'Too many attempts. Please try again in a few minutes.',
  /** Password reset: Cognito always says the code was sent, so nothing is revealed about the number. */
  resetIndiaOnly: 'Codes are sent to Indian (+91) numbers only.',
  resetMaybeSent: 'If this number can receive codes, you\u2019ll get one shortly.',
} as const;

/** The only calling code codes are sent to. */
export const SMS_DIAL_CODE = 91;

const SERVICE_CODES: Record<string, Exclude<SmsCodeRefusalReason, 'blocked'>> = {
  SMS_COUNTRY_NOT_SUPPORTED: 'country_not_supported',
  OTP_RATE_LIMITED: 'rate_limited',
  SMS_TEMPORARILY_UNAVAILABLE: 'temporarily_unavailable',
};

const CODE_IN_TEXT = /\b(SMS_COUNTRY_NOT_SUPPORTED|OTP_RATE_LIMITED|SMS_TEMPORARILY_UNAVAILABLE)(?::(\d+))?/;

const WAF_NAMES = new Set(['ForbiddenException', 'WAFFilteredException']);

/** The error, the SDK exception ApiError kept (`details`) and Amplify's wrapped service error. */
function sources(err: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || depth > 2 || out.includes(value as Record<string, unknown>)) return;
    const record = value as Record<string, unknown>;
    out.push(record);
    for (const key of ['details', 'underlyingError', 'cause']) visit(record[key], depth + 1);
  };
  visit(err, 0);
  return out;
}

function positiveSeconds(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function isWafBlock(records: Record<string, unknown>[], cognito: boolean): boolean {
  for (const r of records) {
    if (errorCode(r) === 'RATE_LIMITED') return true;
    const name = typeof r.name === 'string' ? r.name : '';
    if (WAF_NAMES.has(name) || /waf/i.test(name)) return true;
    if (cognito && errorStatus(r) === 403) return true;
  }
  return false;
}

/** A refusal's message: with the time when it is known and still ahead, else without it. */
function withTime(reason: SmsCodeRefusalReason, retryAt: number | undefined, now: Date): SmsCodeRefusal {
  const at = retryAt === undefined ? null : new Date(retryAt * 1000);
  const ahead = at && !Number.isNaN(at.getTime()) && at.getTime() > now.getTime() ? at : null;
  const time = ahead ? formatRetryTime(ahead, now) : null;
  switch (reason) {
    case 'rate_limited':
      return time
        ? { reason, message: SMS_CODE_COPY.rateLimitedUntil(time), retryAt }
        : { reason, message: SMS_CODE_COPY.rateLimited };
    case 'temporarily_unavailable':
      return time
        ? { reason, message: SMS_CODE_COPY.temporarilyUnavailableUntil(time), retryAt }
        : { reason, message: SMS_CODE_COPY.temporarilyUnavailable };
    case 'country_not_supported':
      return { reason, message: SMS_CODE_COPY.countryNotSupported };
    case 'blocked':
      return { reason, message: SMS_CODE_COPY.blocked };
  }
}

/**
 * Why a code request failed, or null when it is not one of these reasons (show the error as before).
 * `cognito`: the error came from Cognito through Amplify, where a bare 403 is a WAF block.
 */
export function smsCodeRefusal(
  err: unknown,
  options: { cognito?: boolean; now?: Date } = {}
): SmsCodeRefusal | null {
  const now = options.now ?? new Date();
  const records = sources(err);
  if (typeof err === 'string') records.push({ message: err });

  let reason: Exclude<SmsCodeRefusalReason, 'blocked'> | undefined;
  let retryAt: number | undefined;
  for (const r of records) {
    const code = errorCode(r);
    if (!reason && code && SERVICE_CODES[code]) reason = SERVICE_CODES[code];
    for (const key of ['message', 'error']) {
      const text = r[key];
      if (typeof text !== 'string') continue;
      const match = CODE_IN_TEXT.exec(text);
      if (!match) continue;
      reason ??= SERVICE_CODES[match[1]];
      retryAt ??= positiveSeconds(match[2]);
    }
  }
  if (reason) {
    for (const r of records) retryAt ??= positiveSeconds(r.retryAt);
    return withTime(reason, retryAt, now);
  }
  if (isWafBlock(records, Boolean(options.cognito))) {
    return withTime('blocked', undefined, now);
  }
  return null;
}

/** Whether a number in E.164 can receive codes (+91 only). Empty or partial input: not judged. */
export function smsCountrySupported(dialCode: number): boolean {
  return dialCode === SMS_DIAL_CODE;
}

/**
 * The button lock after a refusal with a time: until `retryAt` (ms) for the number it was refused
 * for, or for every number when sending is paused for everyone (`temporarily_unavailable`).
 */
export interface SendLock {
  until: number;
  /** null: every number. */
  target: string | null;
}

export function sendLockFor(refusal: SmsCodeRefusal | null, target: string): SendLock | null {
  if (!refusal?.retryAt) return null;
  if (refusal.reason !== 'rate_limited' && refusal.reason !== 'temporarily_unavailable') return null;
  return { until: refusal.retryAt * 1000, target: refusal.reason === 'rate_limited' ? target : null };
}

export function sendLocked(lock: SendLock | null, target: string, nowMs: number = Date.now()): boolean {
  return Boolean(lock && lock.until > nowMs && (lock.target === null || lock.target === target));
}

/** The locked button's label: "Send code after 9:45 PM". */
export function lockedLabel(action: string, lock: SendLock, now: Date = new Date()): string {
  return `${action} after ${formatRetryTime(new Date(lock.until), now)}`;
}

/**
 * An emailed-code request (link an email): only the WAF block is told apart, as
 * {@link SMS_CODE_COPY.blocked}; the SMS reasons don't apply to email. Null for anything else.
 */
export function emailCodeBlockedMessage(err: unknown): string | null {
  const refusal = smsCodeRefusal(err);
  return refusal?.reason === 'blocked' ? refusal.message : null;
}
