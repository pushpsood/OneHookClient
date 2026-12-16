/**
 * What registration means when the number already has an account (Identity RegisterPhone).
 *
 * A member who left mid-onboarding, or who already has a set-up account, and goes through registration
 * again must never hit a dead end. After a valid code, RegisterPhone answers:
 *
 * - `EXISTING_ACCOUNT` with `signInUsername` and a single-use `signInTicket`: nothing was created and the
 *   invite was not used. The app signs in with the ticket (no second code) and says "welcome back";
 * - `ACCOUNT_UNAVAILABLE`: the account is being deleted, so the number can't be used yet. `retryAt`
 *   (epoch seconds, already rounded and padded by the server) says when it frees up, when known.
 *
 * Any other status (`ONBOARDING`) is a new account.
 */

export type RegistrationOutcome =
  | { kind: 'created' }
  | { kind: 'existing'; username: string; ticket: string }
  | { kind: 'unavailable'; retryAt?: number };

/** Read defensively: an older SDK does not type the sign-in fields or `retryAt`. */
export function registrationOutcome(response: unknown): RegistrationOutcome {
  const r = (response ?? {}) as {
    status?: unknown;
    signInUsername?: unknown;
    signInTicket?: unknown;
    retryAt?: unknown;
  };
  if (r.status === 'ACCOUNT_UNAVAILABLE') {
    // A number, or a numeric string from a looser serializer; anything else means "not known".
    const retryAt =
      typeof r.retryAt === 'number' ? r.retryAt : typeof r.retryAt === 'string' ? Number(r.retryAt) : NaN;
    return Number.isFinite(retryAt) && retryAt > 0 ? { kind: 'unavailable', retryAt } : { kind: 'unavailable' };
  }
  if (
    r.status === 'EXISTING_ACCOUNT' &&
    typeof r.signInUsername === 'string' &&
    r.signInUsername &&
    typeof r.signInTicket === 'string' &&
    r.signInTicket
  ) {
    return { kind: 'existing', username: r.signInUsername, ticket: r.signInTicket };
  }
  return { kind: 'created' };
}

export const EXISTING_ACCOUNT_COPY = {
  title: 'Welcome back',
  unfinished: 'You already started an account with this number. Let\u2019s finish setting it up.',
  setUp: 'You already have an account with this number, so you\u2019re signed in.',
  inviteKept: 'Your invite wasn\u2019t used. You can share it with a friend.',
  unavailable: 'This number can\u2019t be used for a new account right now. Try again later.',
  unavailableUntil: (time: string) =>
    `This number belongs to an account that\u2019s being deleted. You can create a new account with it after ${time}.`,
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
 * What to tell a person whose number belongs to an account being deleted: when they can create a new
 * account with it, or the generic message when the time is unknown or already past.
 */
export function accountUnavailableMessage(
  retryAtSeconds: number | undefined,
  now: Date = new Date(),
  locale?: string | string[]
): string {
  if (typeof retryAtSeconds !== 'number' || !Number.isFinite(retryAtSeconds)) {
    return EXISTING_ACCOUNT_COPY.unavailable;
  }
  const at = new Date(retryAtSeconds * 1000);
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return EXISTING_ACCOUNT_COPY.unavailable;
  return EXISTING_ACCOUNT_COPY.unavailableUntil(formatRetryTime(at, now, locale));
}

export const ACCOUNT_DELETING_COPY = {
  deleting: 'This account is being deleted.',
  deletingUntil: (time: string) =>
    `This account is being deleted. You can create a new account with this number after ${time}.`,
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

function positiveSeconds(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Sign-in to an account that is being deleted, or null for any other error. Three shapes:
 *
 *  - Cognito `NotAuthorizedException` "User is disabled." (deletion is the only thing that disables a
 *    user). Only that exact message: a wrong password is also NotAuthorizedException;
 *  - a Lambda trigger's refusal carrying `ACCOUNT_DELETING:<epochSeconds>` or bare `ACCOUNT_DELETING`
 *    ("PreAuthentication failed with error ACCOUNT_DELETING:1767268800.");
 *  - an Identity 400 with `code: ACCOUNT_DELETING`, the time in the message suffix or in `retryAt`.
 *
 * Says when a new account can use the number when the time is known and still ahead.
 */
export function accountDeletingMessage(
  err: unknown,
  now: Date = new Date(),
  locale?: string | string[]
): string | null {
  const texts = errorTexts(err);
  let deleting = false;
  let retryAt: number | undefined;
  for (const text of texts) {
    const match = /ACCOUNT_DELETING(?::(\d+))?/.exec(text);
    if (match) {
      deleting = true;
      retryAt ??= positiveSeconds(match[1]);
    }
  }
  if (errorField(err, 'code') === 'ACCOUNT_DELETING') deleting = true;
  if (!deleting && texts.some((t) => /^\s*User is disabled\.?\s*$/i.test(t))) deleting = true;
  if (!deleting) return null;
  retryAt ??= positiveSeconds(errorField(err, 'retryAt'));
  if (retryAt === undefined) return ACCOUNT_DELETING_COPY.deleting;
  const at = new Date(retryAt * 1000);
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return ACCOUNT_DELETING_COPY.deleting;
  return ACCOUNT_DELETING_COPY.deletingUntil(formatRetryTime(at, now, locale));
}

/**
 * The sign-in gate's refusal in plain words, or null for any other error: the account is being
 * deleted ({@link accountDeletingMessage}), `ACCOUNT_BANNED`, or `ACCOUNT_SUSPENDED[:untilMs]`.
 * Deletion is checked first, so it is never shown as a suspension.
 */
export function signInRefusalMessage(err: unknown, now: Date = new Date()): string | null {
  const deleting = accountDeletingMessage(err, now);
  if (deleting) return deleting;
  // error-message-guard: reads the refusal code in Cognito's text, never shown
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (message.includes('ACCOUNT_BANNED')) return 'This account can\u2019t be used on OneHook.';
  const suspended = /ACCOUNT_SUSPENDED(?::(\d+))?/.exec(message);
  if (suspended) {
    const until = suspended[1] ? new Date(Number(suspended[1])) : null;
    return until && !Number.isNaN(until.getTime())
      ? `This account is paused until ${until.toLocaleDateString()}.`
      : 'This account is paused for now.';
  }
  return null;
}
