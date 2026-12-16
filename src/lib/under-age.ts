/**
 * Under-18 sign-ups (OneHookBackend docs/account-deletion.md, "Under-18 sign-ups").
 *
 * OneHook is adults-only. `PUT /profile/chat` refuses a date of birth under {@link MIN_AGE} with 400
 * `AGE_REQUIREMENT_NOT_MET`, and during sign-up the backend has already started deleting the account
 * when it answers. Nothing about the refusal is kept, on the server or here: the wizard signs out,
 * removes the account's local data (lib/delete-account.ts) and the sign-in screen says why.
 */
import { errorCode, errorMessage, errorStatus } from './api-errors';
import { MIN_AGE } from '../utils/dob';

export const AGE_REQUIREMENT_NOT_MET = 'AGE_REQUIREMENT_NOT_MET';

/** Shown on the sign-in screen after the wizard signs out. Keep in sync with iOS (OnboardingWizard). */
export const UNDER_AGE_SIGN_UP_CANCELLED =
  `OneHook is for adults (${MIN_AGE}+) only. Your sign-up was cancelled and nothing was kept.`;

/** Profile's refusal of an under-age date of birth (the code; the text only as a fallback). */
export function isUnderAgeRefusal(err: unknown): boolean {
  if (errorStatus(err) !== 400) return false;
  return (
    errorCode(err) === AGE_REQUIREMENT_NOT_MET ||
    errorMessage(err, '').includes(`adults (${MIN_AGE}+) only`)
  );
}

/** Earlier versions kept a per-account lock (`onehook.onboarding.ageBlocked.<sub>`); drop any left over. */
const LEGACY_AGE_LOCK_PREFIX = 'onehook.onboarding.ageBlocked.';

export function forgetLegacyAgeLocks(): void {
  try {
    const storage = window.localStorage;
    const stale: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key?.startsWith(LEGACY_AGE_LOCK_PREFIX)) stale.push(key);
    }
    stale.forEach((key) => storage.removeItem(key));
  } catch {
    /* storage unavailable: nothing to forget */
  }
}
