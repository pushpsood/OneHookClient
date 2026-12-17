/**
 * "Your session ended": every signed-in browser signs out when the account is deleted or Cognito no
 * longer accepts the session (the device was removed, a global sign-out, the user was disabled).
 *
 * Triggers (wired in hooks/use-session-ended.ts and hooks/use-app-notifications.ts):
 *  - a live `ACCOUNT_CLOSED` notification for the signed-in user → "account-closed";
 *  - Amplify's token refresh failing with `NotAuthorizedException` (Hub `tokenRefresh_failure`), or
 *    the authoritative check (Cognito GetUser) rejecting the session when the tab comes back → "revoked".
 *
 * Only `NotAuthorizedException` counts: offline, timeouts and 5xx never sign anyone out. The browser
 * that asked for the deletion marks it ({@link markAccountDeletionRequestedHere}) and keeps its own
 * sign-out, so it is neither signed out twice nor shown a second notice.
 */

/**
 * `signed-out`: this browser was signed out from another device (Sign out, Sign out of all other
 * devices: the `SIGNED_OUT` notification naming this browser's device, or a Chat refusal `SIGNED_OUT`).
 * It signs out like the member's own sign-out and keeps its device key (OneHookBackend
 * docs/history-restore-plan.md 5.13).
 */
export type SessionEndReason = 'account-closed' | 'revoked' | 'signed-out';

export const SESSION_ENDED_COPY: Record<SessionEndReason, string> = {
  'account-closed': 'Your account is being deleted, so you\u2019ve been signed out.',
  revoked: 'You\u2019ve been signed out.',
  'signed-out':
    'You were signed out from another device. Your messages are still on this device; sign in to continue.',
};

/** The authoritative check runs at most this often (tab shown / window focused). */
export const SESSION_CHECK_THROTTLE_MS = 60_000;

/**
 * Cognito refused the session: a revoked access or refresh token, or a disabled user. Amplify names
 * its service errors after Cognito's error type; nothing else (network, timeout, 5xx) matches.
 */
export function isSessionRevokedError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && name.startsWith('NotAuthorizedException');
}

// ── This browser asked for the deletion ─────────────────────────────────────

let deletionRequestedHere = false;

/** Call before `DELETE /profile`: this browser signs itself out as it always has. */
export function markAccountDeletionRequestedHere(): void {
  deletionRequestedHere = true;
}

/** The delete failed: this browser is an ordinary signed-in one again. */
export function clearAccountDeletionRequestedHere(): void {
  deletionRequestedHere = false;
}

export function accountDeletionRequestedHere(): boolean {
  return deletionRequestedHere;
}

// ── One sign-out at a time ──────────────────────────────────────────────────

let ending = false;

/**
 * Claims the single forced sign-out. False when one is already running or this browser asked for the
 * deletion (it signs out on its own). Pair with {@link releaseSessionEnd} once signed out.
 */
export function claimSessionEnd(): boolean {
  if (ending || deletionRequestedHere) return false;
  ending = true;
  return true;
}

export function releaseSessionEnd(): void {
  ending = false;
}

// ── Requests from anywhere (notifications) ──────────────────────────────────

type SessionEndListener = (reason: SessionEndReason) => void;
const listeners = new Set<SessionEndListener>();

/** Asks the signed-in shell to end the session (no-op when none is mounted). */
export function requestSessionEnd(reason: SessionEndReason): void {
  for (const listener of [...listeners]) listener(reason);
}

export function onSessionEndRequested(listener: SessionEndListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ── The notice the sign-in screen shows ─────────────────────────────────────

const NOTICE_KEY = 'onehook:signed-out-notice';

/** Handed to the sign-in screen (this tab only), which shows it once and clears it. */
export function setSignedOutNotice(message: string): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, message);
  } catch {
    /* storage unavailable: the sign-in screen just has no notice */
  }
}

export function peekSignedOutNotice(): string | null {
  try {
    return sessionStorage.getItem(NOTICE_KEY);
  } catch {
    return null;
  }
}

export function clearSignedOutNotice(): void {
  try {
    sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    /* ignore */
  }
}

/** Test-only: forget module state between cases. */
export function resetSessionEndedForTests(): void {
  deletionRequestedHere = false;
  ending = false;
  listeners.clear();
}
