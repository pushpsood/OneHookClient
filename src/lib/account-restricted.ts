/**
 * A SUSPENDED or BANNED member (ban appeals; OneHookBackend packages/identity/README.md "Ban ledger and
 * appeals", OneHookBackend/docs/contracts/ban-appeals.md). The restricted screen
 * (components/auth/AccountRestricted.tsx) explains the state, takes an appeal and offers "Delete my data".
 * It is reached from:
 *
 *  - the sign-in refusal (Cognito "PreTokenGeneration failed with error ACCOUNT_BANNED;ticket=<t>." or
 *    "…ACCOUNT_SUSPENDED:<untilMs>;ticket=<t>."; lib/existing-account.ts `signInRestriction`). The ticket
 *    may be missing (the backend could not sign one): the screen then offers to verify the number again;
 *  - the RegisterPhone refusal: 403 `{code: ACCOUNT_BANNED | ACCOUNT_SUSPENDED, until?, appealTicket}`, for
 *    an existing account or a number in the ban ledger with no account ({@link registrationRestriction});
 *  - a refusal of the signed-in session ({@link accountRestrictedRefusal}): any member REST route answers
 *    403 `{code, signOut: true, until?}`, AppSync `errorType` Unauthorized with `errorInfo {reason, signOut,
 *    until?}`, or the `ACCOUNT_RESTRICTED` notification arrives. The app signs out keeping its message keys
 *    (hooks/use-session-ended.ts) and shows the screen without a ticket: "Verify your number" (a code
 *    sign-in) yields the sign-in refusal, which carries one.
 *
 * The appeal ticket is opaque: the app passes it back unchanged and never reads it. Whether the refusal is
 * about an existing account (`subjectKind` USER: appeal and "Delete my data") or a ban-ledger number with no
 * account (LEDGER: appeal only) comes from `subjectKind` on the RegisterPhone 403 and on GetAppealStatus
 * ({@link subjectFromKind}). The sign-in refusal is always about an account. Without `subjectKind` (an older
 * backend) the app assumes an account, and a 409 `NO_ACCOUNT` from the deletion switches to the ledger texts.
 */
import { errorCode, errorStatus } from './api-errors';

export type RestrictedState = 'BANNED' | 'SUSPENDED';

export interface AccountRestriction {
  state: RestrictedState;
  /** When a suspension ends, epoch ms. */
  until?: number;
  /** The appeal ticket (30 minutes; the appeal routes only). Absent mid-session and when none was signed. */
  ticket?: string;
  /**
   * From `subjectKind`: `account` (USER) or `ledger` (LEDGER: a ban-ledger number with no account, RegisterPhone
   * only; there is nothing to delete). GetAppealStatus's `subjectKind` replaces it once the screen loads.
   */
  subject: 'account' | 'ledger';
  /** `sign-in` / `registration`: refused after the code; `session`: a signed-in session was refused. */
  source: 'sign-in' | 'registration' | 'session';
}

/** The restricted screen's texts (the same on web, iOS and Android). */
export const ACCOUNT_RESTRICTED_COPY = {
  bannedTitle: 'Your account is banned',
  suspendedTitle: 'Your account is suspended',
  bannedBody:
    "You can't use OneHook while your account is banned. If you think this is a mistake, you can appeal and a moderator will review your case.",
  suspendedBody: (date: string) =>
    `You can't use OneHook until ${date}. If you think this is a mistake, you can appeal and a moderator will review your case.`,
  /** A suspension without an end date (not expected from the backend). */
  suspendedBodyNoDate:
    "You can't use OneHook while your account is suspended. If you think this is a mistake, you can appeal and a moderator will review your case.",
  ledgerTitle: "This number can't be used to join OneHook",
  ledgerBody:
    "This phone number is linked to an account that was banned. If this isn't you, or you think this is a mistake, you can appeal.",
  appealLabel: 'Your appeal',
  sendAppeal: 'Send appeal',
  appealSent: "Appeal sent. A moderator will review it. We'll let you know the outcome the next time you check here.",
  appealOpen: 'Your appeal is being reviewed.',
  appealTooSoon: (date: string) => `You can appeal again on ${date}.`,
  lastAppealUpheld: 'Your last appeal was reviewed and the decision was kept.',
  appealTooShort: 'Write at least 10 characters.',
  appealFailed: "We couldn't send your appeal. Try again.",
  deleteData: 'Delete my data',
  deleteConfirmBanned:
    "This deletes your profile, photos and messages. Your account stays banned: this phone number can't be used to join again.",
  deleteConfirmSuspended: "This deletes your profile, photos and messages. This can't be undone.",
  cancel: 'Cancel',
  deleteDone: 'Your data is being deleted.',
  deleteFailed: "We couldn't start deleting your data. Try again.",
  /** No ticket yet (a session refused mid-way): the code sign-in yields one. */
  verifyNumber: 'Verify your number',
  /** The sign-in refusal had no ticket, or the ticket expired (401 APPEAL_TICKET_INVALID). */
  verifyNumberAgain: 'Verify your number again',
  ticketExpired: 'This page has expired. Verify your number again to appeal or delete your data.',
  notRestricted: 'Your account is no longer restricted. Sign in again.',
  signInAgain: 'Sign in',
  loadFailed: "We couldn't load your appeal. Try again.",
  tryAgain: 'Try again',
} as const;

/** Appeal text bounds, in Unicode code points after trimming (SubmitAppeal). */
export const APPEAL_MIN_CHARS = 10;
export const APPEAL_MAX_CHARS = 1000;

export function appealLength(text: string): number {
  return [...text.trim()].length;
}

/** The suspension end, in the member's local date and time. */
export function formatRestrictedUntil(until: number, locale?: string | string[]): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(until));
}

/** The next allowed appeal day, in the member's locale. */
export function formatAppealDate(at: number, locale?: string | string[]): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(at));
}

/** The `account_restricted.appeal_submit` value for the screen's variant. */
export function restrictionTelemetryValue(r: Pick<AccountRestriction, 'state' | 'subject'>): 'banned' | 'suspended' | 'ledger' {
  if (r.subject === 'ledger') return 'ledger';
  return r.state === 'BANNED' ? 'banned' : 'suspended';
}

const RESTRICTED_CODES: Record<string, RestrictedState> = {
  ACCOUNT_BANNED: 'BANNED',
  ACCOUNT_SUSPENDED: 'SUSPENDED',
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const validMs = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
};

/**
 * The screen for a `subjectKind` (`AppealSubjectKind`): `USER` an account, `LEDGER` a ban-ledger number with
 * no account. Null when absent or unknown (an older backend).
 */
export function subjectFromKind(kind: unknown): AccountRestriction['subject'] | null {
  if (kind === 'USER') return 'account';
  if (kind === 'LEDGER') return 'ledger';
  return null;
}

/** The error, its `details` (ApiError keeps the SDK exception there) and its `errors[]` entries. */
function sources(err: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const add = (value: unknown) => {
    const r = record(value);
    if (r && !out.includes(r)) out.push(r);
  };
  add(err);
  add(record(err)?.details);
  for (const base of [...out]) {
    const errors = base.errors;
    if (Array.isArray(errors)) errors.forEach(add);
  }
  // A subscription that failed to start: "Connection failed: <the AppSync payload as JSON>".
  for (const base of [...out]) {
    const text = base.message;
    if (typeof text !== 'string' || !text.includes('ACCOUNT_')) continue;
    const json = text.indexOf('{');
    if (json < 0) continue;
    try {
      const parsed = JSON.parse(text.slice(json));
      add(parsed);
      const errors = record(parsed)?.errors;
      if (Array.isArray(errors)) errors.forEach(add);
    } catch {
      /* not JSON */
    }
  }
  return out;
}

/** A field from the error or its `details`. */
function field(err: unknown, key: string): unknown {
  for (const source of sources(err)) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

/**
 * RegisterPhone's refusal of a restricted number, after the code: 403 `ACCOUNT_BANNED` /
 * `ACCOUNT_SUSPENDED` with `appealTicket`, `subjectKind` (and `until` for a suspension). Null for anything else.
 */
export function registrationRestriction(err: unknown): AccountRestriction | null {
  if (errorStatus(err) !== 403) return null;
  const code = errorCode(err) ?? (typeof field(err, 'code') === 'string' ? (field(err, 'code') as string) : undefined);
  const state = code ? RESTRICTED_CODES[code] : undefined;
  if (!state) return null;
  const rawTicket = field(err, 'appealTicket');
  const ticket = typeof rawTicket === 'string' && rawTicket ? rawTicket : undefined;
  const until = state === 'SUSPENDED' ? validMs(field(err, 'until')) : undefined;
  return {
    state,
    ...(until ? { until } : {}),
    ...(ticket ? { ticket } : {}),
    // Without subjectKind (an older backend): an account; a 409 NO_ACCOUNT on deletion corrects it.
    subject: subjectFromKind(field(err, 'subjectKind')) ?? 'account',
    source: 'registration',
  };
}

/**
 * A signed-in session refused because the account was suspended or banned: a member REST route's 403
 * `{code: ACCOUNT_SUSPENDED | ACCOUNT_BANNED, signOut: true, until?}`, or AppSync's `errorInfo.reason`
 * (in any shape Amplify reports). Null for anything else, including RegisterPhone's refusal (no
 * `signOut`: there is no session).
 */
export function accountRestrictedRefusal(err: unknown): Pick<AccountRestriction, 'state' | 'until'> | null {
  for (const source of sources(err)) {
    const info = record(source.errorInfo);
    const reason = typeof info?.reason === 'string' ? RESTRICTED_CODES[info.reason] : undefined;
    if (reason) {
      const until = reason === 'SUSPENDED' ? validMs(info?.until) : undefined;
      return { state: reason, ...(until ? { until } : {}) };
    }
    const code = typeof source.code === 'string' ? RESTRICTED_CODES[source.code] : undefined;
    if (code && source.signOut === true) {
      const until = code === 'SUSPENDED' ? validMs(source.until) : undefined;
      return { state: code, ...(until ? { until } : {}) };
    }
  }
  return null;
}

/** The `ACCOUNT_RESTRICTED` notification's state: `state` when the schema has it, else from the body. */
export function notificationRestriction(n: {
  state?: unknown;
  until?: unknown;
  body?: unknown;
}): Pick<AccountRestriction, 'state' | 'until'> {
  const state: RestrictedState =
    n.state === 'BANNED' || n.state === 'SUSPENDED'
      ? n.state
      : typeof n.body === 'string' && /banned/i.test(n.body)
        ? 'BANNED'
        : 'SUSPENDED';
  const until = state === 'SUSPENDED' ? validMs(n.until) : undefined;
  return { state, ...(until ? { until } : {}) };
}

// ── Reported app-wide (the signed-in shell signs out: hooks/use-session-ended.ts) ─────────────────

type RestrictedListener = (restriction: Pick<AccountRestriction, 'state' | 'until'>) => void;
const listeners = new Set<RestrictedListener>();

export function onAccountRestricted(listener: RestrictedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportAccountRestricted(restriction: Pick<AccountRestriction, 'state' | 'until'>): void {
  for (const listener of [...listeners]) listener(restriction);
}

/** Reports `err` when it is a session refusal for a restricted account. True when it was. */
export function reportIfAccountRestricted(err: unknown): boolean {
  const restriction = accountRestrictedRefusal(err);
  if (!restriction) return false;
  reportAccountRestricted(restriction);
  return true;
}

/** The restriction handed to the sign-in route (React Router location state), or null. */
export function restrictionFromLocationState(state: unknown): AccountRestriction | null {
  const r = record(record(state)?.accountRestriction);
  if (!r || (r.state !== 'BANNED' && r.state !== 'SUSPENDED')) return null;
  const until = validMs(r.until);
  const source = r.source === 'registration' || r.source === 'session' ? r.source : 'sign-in';
  return {
    state: r.state,
    ...(until ? { until } : {}),
    ...(typeof r.ticket === 'string' && r.ticket ? { ticket: r.ticket } : {}),
    subject: r.subject === 'ledger' ? 'ledger' : 'account',
    source,
  };
}

/** Location state that makes `/login` show the restricted screen. */
export function restrictedLocationState(restriction: AccountRestriction): { accountRestriction: AccountRestriction } {
  return { accountRestriction: restriction };
}

/**
 * {@link reportIfAccountRestricted}, returning the error, for an AppSync call's failure path:
 * `throw reportingRestriction(toGraphQLError(raw, …))`.
 */
export function reportingRestriction<T>(err: T): T {
  reportIfAccountRestricted(err);
  return err;
}
