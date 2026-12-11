/**
 * What registration means when the number already has an account (Identity RegisterPhone).
 *
 * A member who left mid-onboarding, or who already has a set-up account, and goes through registration
 * again must never hit a dead end. After a valid code, RegisterPhone answers:
 *
 * - `EXISTING_ACCOUNT` with `signInUsername` and a single-use `signInTicket`: nothing was created and the
 *   invite was not used. The app signs in with the ticket (no second code) and says "welcome back";
 * - `ACCOUNT_UNAVAILABLE`: the account is being deleted, so the number can't be used yet. `retryAfter`
 *   (epoch seconds, already rounded and padded by the server) says when it frees up, when known.
 *
 * Any other status (`ONBOARDING`) is a new account.
 */

export type RegistrationOutcome =
  | { kind: 'created' }
  | { kind: 'existing'; username: string; ticket: string }
  | { kind: 'unavailable'; retryAfter?: number };

/** Read defensively: an older SDK does not type the sign-in fields or `retryAfter`. */
export function registrationOutcome(response: unknown): RegistrationOutcome {
  const r = (response ?? {}) as {
    status?: unknown;
    signInUsername?: unknown;
    signInTicket?: unknown;
    retryAfter?: unknown;
  };
  if (r.status === 'ACCOUNT_UNAVAILABLE') {
    // A number, or a numeric string from a looser serializer; anything else means "not known".
    const retryAfter =
      typeof r.retryAfter === 'number' ? r.retryAfter : typeof r.retryAfter === 'string' ? Number(r.retryAfter) : NaN;
    return Number.isFinite(retryAfter) && retryAfter > 0 ? { kind: 'unavailable', retryAfter } : { kind: 'unavailable' };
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
  retryAfterSeconds: number | undefined,
  now: Date = new Date(),
  locale?: string | string[]
): string {
  if (typeof retryAfterSeconds !== 'number' || !Number.isFinite(retryAfterSeconds)) {
    return EXISTING_ACCOUNT_COPY.unavailable;
  }
  const at = new Date(retryAfterSeconds * 1000);
  if (Number.isNaN(at.getTime()) || at.getTime() <= now.getTime()) return EXISTING_ACCOUNT_COPY.unavailable;
  return EXISTING_ACCOUNT_COPY.unavailableUntil(formatRetryTime(at, now, locale));
}

/**
 * The sign-in gate's refusal (`ACCOUNT_SUSPENDED[:untilMs]`, `ACCOUNT_BANNED`) in plain words, or null
 * for any other error.
 */
export function signInRefusalMessage(err: unknown): string | null {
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
