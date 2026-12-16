/**
 * The onboarding age check is answered once.
 *
 * Profile refuses a date of birth under {@link MIN_AGE} (`PUT /profile/chat`, 400 "You must be at
 * least 18 to use OneHook"). The wizard used to send the member back to the date field, so they could
 * simply try an older date. Now that answer is final on this browser: the wizard shows why it cannot
 * continue and offers only sign-out and Delete account. A date the member confirmed ("I have checked
 * my date of birth…") that the same rule refuses locally counts the same, since the server would
 * refuse it too.
 *
 * The record is per account (`…ageBlocked.<sub>`), so it is removed with the account's other local
 * data when the account is deleted (lib/deleted-account-cleanup.ts). This is a client courtesy only;
 * the server must remember the refusal to make it binding (see the audit report).
 */
import { errorMessage, errorStatus } from './api-errors';
import { MIN_AGE } from '../utils/dob';

const AGE_BLOCKED_PREFIX = 'onehook.onboarding.ageBlocked.';

export const AGE_GATE_COPY = {
  title: 'You can\u2019t use OneHook yet',
  body: `You must be at least ${MIN_AGE} to use OneHook. Your date of birth can\u2019t be changed after it has been checked.`,
} as const;

/** Profile's refusal of an under-age date of birth. */
export function isUnderAgeRefusal(err: unknown): boolean {
  return errorStatus(err) === 400 && new RegExp(`at least ${MIN_AGE}`).test(errorMessage(err, ''));
}

export function isAgeBlocked(userId: string | undefined): boolean {
  if (!userId) return false;
  try {
    return window.localStorage.getItem(`${AGE_BLOCKED_PREFIX}${userId}`) === '1';
  } catch {
    return false;
  }
}

export function recordAgeBlocked(userId: string | undefined): void {
  if (!userId) return;
  try {
    window.localStorage.setItem(`${AGE_BLOCKED_PREFIX}${userId}`, '1');
  } catch {
    /* storage unavailable: the block lasts for this visit */
  }
}
