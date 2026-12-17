/**
 * What registration means when the number already has an account (Identity RegisterPhone).
 *
 * A member who left mid-onboarding, or who already has a set-up account, and goes through registration
 * again must never hit a dead end. After a valid code, RegisterPhone answers:
 *
 * - `EXISTING_ACCOUNT` with `signInUsername` and a single-use `signInTicket`: nothing was created and the
 *   invite was not used. The app signs in with the ticket (no second code) and says "welcome back";
 * - `ACCOUNT_UNAVAILABLE`: the account is being deleted, so the number can't be used yet. The code is
 *   not consumed; the app leaves the code step. No time is ever shown, even if an older backend sends
 *   `retryAt`: a time shown only when no preservation hold applies would reveal the hold.
 *
 * Any other status (`ONBOARDING`) is a new account. It also carries `signInUsername` and `signInTicket`
 * unless the ticket could not be stored, so the app signs in to it without a second code.
 */

import type { AccountRestriction } from './account-restricted';

export type RegistrationOutcome =
  | { kind: 'created'; signIn?: { username: string; ticket: string } }
  | { kind: 'existing'; username: string; ticket: string }
  | { kind: 'unavailable' };

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** Read defensively: an older SDK does not type the sign-in fields on every status. */
export function registrationOutcome(response: unknown): RegistrationOutcome {
  const r = (response ?? {}) as {
    status?: unknown;
    signInUsername?: unknown;
    signInTicket?: unknown;
  };
  if (r.status === 'ACCOUNT_UNAVAILABLE') return { kind: 'unavailable' };
  const ticket = nonEmpty(r.signInUsername) && nonEmpty(r.signInTicket)
    ? { username: r.signInUsername, ticket: r.signInTicket }
    : null;
  if (r.status === 'EXISTING_ACCOUNT' && ticket) return { kind: 'existing', ...ticket };
  return ticket ? { kind: 'created', signIn: ticket } : { kind: 'created' };
}

export const EXISTING_ACCOUNT_COPY = {
  title: 'Welcome back',
  unfinished: 'You already started an account with this number. Let\u2019s finish setting it up.',
  setUp: 'You already have an account with this number, so you\u2019re signed in.',
  inviteKept: 'Your invite wasn\u2019t used. You can share it with a friend.',
  unavailable: 'This number\u2019s account is being deleted. Try again later.',
  signInFailed: 'You already have an account with this number, but we couldn\u2019t sign you in here. Sign in with your number instead.',
} as const;

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/**
 * When the number frees up, in the user's locale and time zone: the short time if that is today
 * ("9:45 PM"), "tomorrow at 1:05 AM" if tomorrow, else the short date and time.
 */
export function formatRetryTime(at: Date, now: Date = new Date(), locale?: string | string[]): string {
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at);
  if (sameLocalDay(at, now)) return time;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (sameLocalDay(at, tomorrow)) return `tomorrow at ${time}`;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(at);
}

/**
 * What to tell a person whose number belongs to an account being deleted. Never a time (see
 * {@link registrationOutcome}).
 */
export function accountUnavailableMessage(): string {
  return EXISTING_ACCOUNT_COPY.unavailable;
}

export const ACCOUNT_DELETING_COPY = {
  deleting: 'This account is being deleted.',
} as const;

/** Every text a failed call may carry: its message, the body's `error`, and the same on `details`. */
function errorTexts(err: unknown): string[] {
  if (typeof err === 'string') return [err];
  if (!err || typeof err !== 'object') return [];
  const out: string[] = [];
  for (const source of [err, (err as { details?: unknown }).details]) {
    if (!source || typeof source !== 'object') continue;
    for (const key of ['message', 'error'] as const) {
      const value = (source as Record<string, unknown>)[key];
      if (typeof value === 'string' && value) out.push(value);
    }
  }
  return out;
}

/** A field read from the error itself or its `details` (the SDK exception kept by ApiError). */
function errorField(err: unknown, key: string): unknown {
  if (!err || typeof err !== 'object') return undefined;
  const direct = (err as Record<string, unknown>)[key];
  if (direct !== undefined && direct !== null) return direct;
  const details = (err as { details?: unknown }).details;
  return details && typeof details === 'object' ? (details as Record<string, unknown>)[key] : undefined;
}

/**
 * Sign-in to an account that is being deleted, or null for any other error. Three shapes:
 *
 *  - Cognito `NotAuthorizedException` "User is disabled." (deletion is the only thing that disables a
 *    user). Only that exact message: a wrong password is also NotAuthorizedException;
 *  - a Lambda trigger's refusal carrying `ACCOUNT_DELETING` ("DefineAuthChallenge failed with error
 *    ACCOUNT_DELETING."; older backends appended `:<epochSeconds>`);
 *  - an Identity 400 with `code: ACCOUNT_DELETING`.
 *
 * Never says when: a time shown only when no preservation hold applies would reveal the hold, so any
 * time an older backend sends is ignored.
 */
export function accountDeletingMessage(err: unknown): string | null {
  const texts = errorTexts(err);
  let deleting = texts.some((text) => text.includes('ACCOUNT_DELETING'));
  if (errorField(err, 'code') === 'ACCOUNT_DELETING') deleting = true;
  if (!deleting && texts.some((t) => /^\s*User is disabled\.?\s*$/i.test(t))) deleting = true;
  return deleting ? ACCOUNT_DELETING_COPY.deleting : null;
}

export const SIGN_IN_REFUSAL_COPY = {
  banned: 'This account can\u2019t be used on OneHook.',
  suspended: 'This account is paused for now.',
  suspendedUntil: (date: string) => `This account is paused until ${date}.`,
  /** PreTokenGeneration: a Cognito user with no member profile (a registration that never finished). */
  notFound: 'There\u2019s no OneHook account for this sign-in. If you were signing up, redeem your invite again.',
  /** The code was deleted after too many wrong tries; a new one is needed. */
  attemptsExceeded: 'Too many attempts. Request a new code.',
} as const;

/** An auth-router refusal code in Cognito's text ("<Trigger> failed with error CODE[:n]."). */
const ROUTER_CODE = /\b(ACCOUNT_DELETING|ACCOUNT_BANNED|ACCOUNT_SUSPENDED|ACCOUNT_NOT_FOUND|OTP_ATTEMPTS_EXCEEDED)(?::(\d+))?/;

/**
 * The appeal ticket the auth-router appends to a ban or suspension refusal after a correct code
 * ("…ACCOUNT_BANNED;ticket=<t>.", "…ACCOUNT_SUSPENDED:<untilMs>;ticket=<t>."). Cognito's closing `.` is
 * not part of it.
 */
const APPEAL_TICKET = /;ticket=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/;

/**
 * A sign-in refused because the account is banned or suspended, for the restricted screen
 * (lib/account-restricted.ts), or null for any other error (an account being deleted included). The
 * ticket is absent when the backend could not sign one; the screen then offers to verify again.
 */
export function signInRestriction(err: unknown): AccountRestriction | null {
  if (accountDeletingMessage(err)) return null;
  for (const text of errorTexts(err)) {
    const match = ROUTER_CODE.exec(text);
    if (!match) continue;
    if (match[1] !== 'ACCOUNT_BANNED' && match[1] !== 'ACCOUNT_SUSPENDED') return null;
    const state = match[1] === 'ACCOUNT_BANNED' ? 'BANNED' : 'SUSPENDED';
    const until = state === 'SUSPENDED' && match[2] ? Number(match[2]) : NaN;
    const ticket = APPEAL_TICKET.exec(text)?.[1];
    return {
      state,
      ...(Number.isFinite(until) && until > 0 ? { until } : {}),
      ...(ticket ? { ticket } : {}),
      subject: 'account',
      source: 'sign-in',
    };
  }
  return null;
}

/** The auth-router code a failed sign-in carries, or null. */
export function signInRefusalCode(err: unknown): string | null {
  for (const text of errorTexts(err)) {
    const match = ROUTER_CODE.exec(text);
    if (match) return match[1];
  }
  return null;
}

/** True when the text is a Cognito Lambda trigger's failure ("PreTokenGeneration failed with error …"). */
export function isTriggerFailureText(err: unknown): boolean {
  return errorTexts(err).some((text) => /failed with error/i.test(text));
}

/**
 * The sign-in gate's refusal in plain words, or null for any other error: the account is being
 * deleted ({@link accountDeletingMessage}), `ACCOUNT_BANNED`, `ACCOUNT_SUSPENDED[:untilMs]`,
 * `ACCOUNT_NOT_FOUND` or `OTP_ATTEMPTS_EXCEEDED`. Deletion is checked first, so it is never shown as a
 * suspension.
 */
export function signInRefusalMessage(err: unknown): string | null {
  const deleting = accountDeletingMessage(err);
  if (deleting) return deleting;
  for (const text of errorTexts(err)) {
    const match = ROUTER_CODE.exec(text);
    if (!match) continue;
    switch (match[1]) {
      case 'ACCOUNT_BANNED':
        return SIGN_IN_REFUSAL_COPY.banned;
      case 'ACCOUNT_NOT_FOUND':
        return SIGN_IN_REFUSAL_COPY.notFound;
      case 'OTP_ATTEMPTS_EXCEEDED':
        return SIGN_IN_REFUSAL_COPY.attemptsExceeded;
      case 'ACCOUNT_SUSPENDED': {
        const until = match[2] ? new Date(Number(match[2])) : null;
        return until && !Number.isNaN(until.getTime())
          ? SIGN_IN_REFUSAL_COPY.suspendedUntil(until.toLocaleDateString())
          : SIGN_IN_REFUSAL_COPY.suspended;
      }
    }
  }
  return null;
}
