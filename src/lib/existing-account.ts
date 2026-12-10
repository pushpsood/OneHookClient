/**
 * What registration means when the number already has an account (Identity RegisterPhone).
 *
 * A member who left mid-onboarding, or who already has a set-up account, and goes through registration
 * again must never hit a dead end. After a valid code, RegisterPhone answers:
 *
 * - `EXISTING_ACCOUNT` with `signInUsername` and a single-use `signInTicket`: nothing was created and the
 *   invite was not used. The app signs in with the ticket (no second code) and says "welcome back";
 * - `ACCOUNT_UNAVAILABLE`: the account is being deleted, so the number can't be used yet.
 *
 * Any other status (`ONBOARDING`) is a new account.
 */

export type RegistrationOutcome =
  | { kind: 'created' }
  | { kind: 'existing'; username: string; ticket: string }
  | { kind: 'unavailable' };

/** Read defensively: an older SDK does not type the two sign-in fields. */
export function registrationOutcome(response: unknown): RegistrationOutcome {
  const r = (response ?? {}) as { status?: unknown; signInUsername?: unknown; signInTicket?: unknown };
  if (r.status === 'ACCOUNT_UNAVAILABLE') return { kind: 'unavailable' };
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
  signInFailed: 'You already have an account with this number, but we couldn\u2019t sign you in here. Sign in with your number instead.',
} as const;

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
