/**
 * "Delete account", from Profile > Account settings and from the onboarding wizard (Apple requires
 * deletion wherever an account can be created; the web matches iOS).
 *
 * `DELETE /profile/{userId}` records the request; the backend cuts access and erases the account
 * (it accepts a member with no profile yet, so it works part-way through onboarding). This browser
 * then forgets the account ({@link forgetDeletedAccountCredentials}), signs out without trying to
 * secure a history key nobody can use any more, and removes every local trace of the account
 * ({@link clearDeletedAccountLocalData}). Other tabs follow the sign-out (lib/sign-out-sync.ts); other
 * browsers get `ACCOUNT_CLOSED` and clean up the same way (hooks/use-session-ended.ts).
 */
import { ProfileApi } from '../api/profile';
import { getCognitoAuth } from './cognito-auth';
import {
  accountPasskeyUserHandle,
  clearDeletedAccountLocalData,
  forgetDeletedAccountCredentials,
} from './deleted-account-cleanup';
import { forgetRememberedAccount } from './remembered-accounts';
import { clearAccountDeletionRequestedHere, markAccountDeletionRequestedHere } from './session-ended';

/** What the member types to confirm. */
export const DELETE_CONFIRM_WORD = 'DELETE';

export interface AccountToDelete {
  /** The Cognito `sub` (the profile id). */
  userId: string;
  /** Phone, email and username, so they leave the saved-identifier list. */
  identifiers: readonly (string | null | undefined)[];
}

export interface DeletedAccountSession {
  sub: string;
  passkeyUserHandle: string | null;
  usernames: string[];
}

/**
 * Asks the backend to delete the account and forgets it on this browser. Rejects when the request
 * failed (nothing is changed then); the caller signs out with {@link signOutDeletedAccount}.
 */
export async function requestAccountDeletion(account: AccountToDelete): Promise<DeletedAccountSession> {
  const auth = getCognitoAuth();
  // Read before the delete, while the session can still ask Cognito. Never throws.
  let passkeyUserHandle: string | null = null;
  try {
    passkeyUserHandle = await accountPasskeyUserHandle(account.userId, auth);
  } catch {
    /* no handle: the password manager just isn't told */
  }
  let usernames: string[] = [];
  try {
    const username = (await auth.getCurrentUser())?.username;
    if (username) usernames = [username];
  } catch {
    /* Amplify's keys are still found by the remembered entry or the sub */
  }
  // This browser signs itself out; an ACCOUNT_CLOSED notification or the revoked session must not
  // sign it out a second time (lib/session-ended.ts).
  markAccountDeletionRequestedHere();
  try {
    await ProfileApi.delete(account.userId);
  } catch (err) {
    clearAccountDeletionRequestedHere();
    throw err;
  }
  // The account is gone: don't offer it on this browser's sign-in screen any more, and ask the
  // password manager to hide its passkeys.
  forgetRememberedAccount(account.userId);
  forgetDeletedAccountCredentials({ passkeyUserHandle, identifiers: account.identifiers });
  return { sub: account.userId, passkeyUserHandle, usernames };
}

/**
 * Signs this browser out of a deleted account and removes its local data. The keys are not secured
 * first (`keysAlreadyGone`): they belong to an account that no longer exists and are deleted here.
 * Never throws.
 */
export async function signOutDeletedAccount(session: DeletedAccountSession): Promise<void> {
  // Read before the sign-out removes it: Amplify names this session's keys with this username.
  const usernames = [...session.usernames, ...amplifyLastAuthUsers()];
  try {
    await getCognitoAuth().logout({ keysAlreadyGone: true });
  } catch (e) {
    console.error('Logout error', e);
  }
  await clearDeletedAccountLocalData({ ...session, usernames });
}

/** Amplify's `CognitoIdentityServiceProvider.<client>.LastAuthUser` values on this browser. */
function amplifyLastAuthUsers(): string[] {
  try {
    const storage = window.localStorage;
    const out: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key?.startsWith('CognitoIdentityServiceProvider.') || !key.endsWith('.LastAuthUser')) continue;
      const user = storage.getItem(key);
      if (user) out.push(user);
    }
    return out;
  } catch {
    return [];
  }
}
