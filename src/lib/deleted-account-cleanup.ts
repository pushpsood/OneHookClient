/**
 * After a member deletes their account, this browser stops offering it: the password manager is told
 * the account's passkeys are no longer accepted (passkey-user-details.ts), and its phone, email and
 * username leave the saved-identifier list (saved-password.ts). Best effort; never blocks or fails
 * the deletion.
 *
 * Once it is signed out, {@link clearDeletedAccountLocalData} removes everything this browser still
 * keeps for the account: its device key and history key (IndexedDB), its "Continue as" entry, and
 * every localStorage / sessionStorage entry of the account (Mr OneHook transcripts and preferences,
 * presence credential, known passkeys, dismissed prompts, reaction usage, media previews, Amplify's
 * remembered-device keys). Used by the browser that deleted the account and by every browser told
 * `ACCOUNT_CLOSED` (hooks/use-session-ended.ts).
 */
import { signalAccountPasskeysRemoved, forgetReportedPasskeyLabel, type SignalDeps } from './passkey-user-details';
import { forgetRememberedAccount, loadRememberedAccounts } from './remembered-accounts';
import { forgetSavedIdentifier } from './saved-password';
import { deleteLocalKeys, resetSharedEncryptionState } from './chat-encryption';
import { STORAGE_KEY_LAST_COORDS } from '../utils/location';
import { clearCachedMediaPreviews } from '../utils/profile-image';

/** How long the deletion waits for the user handle lookup before going ahead without it. */
export const PASSKEY_HANDLE_LOOKUP_TIMEOUT_MS = 3000;

/**
 * The account's WebAuthn user handle (base64url): the remembered account's, else Cognito's
 * (`getPasskeyUserHandle`). Read BEFORE the delete, while the session can still ask Cognito. Null
 * when unknown, on failure or after {@link PASSKEY_HANDLE_LOOKUP_TIMEOUT_MS}; never throws.
 */
export async function accountPasskeyUserHandle(
  sub: string | undefined,
  auth: { getPasskeyUserHandle(): Promise<{ userHandle: string } | null> } | null,
  timeoutMs: number = PASSKEY_HANDLE_LOOKUP_TIMEOUT_MS
): Promise<string | null> {
  const remembered = sub ? loadRememberedAccounts().find((a) => a.sub === sub)?.passkeyUserHandle : null;
  if (remembered) return remembered;
  if (!auth) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const handle = await Promise.race([auth.getPasskeyUserHandle(), timeout]);
    return handle?.userHandle || null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Call after the delete succeeded: hides the account's passkeys in the password manager (fire and
 * forget) and forgets its identifiers from the saved-identifier list. Never throws.
 */
export function forgetDeletedAccountCredentials(
  account: { passkeyUserHandle: string | null; identifiers: readonly (string | null | undefined)[] },
  deps: SignalDeps = {}
): void {
  try {
    void signalAccountPasskeysRemoved(account.passkeyUserHandle, deps);
  } catch {
    /* never fail the deletion */
  }
  for (const id of account.identifiers) {
    if (id) forgetSavedIdentifier(id);
  }
}

/** Amplify keeps its tokens and remembered-device keys under `CognitoIdentityServiceProvider.<client>.<username>.*`. */
const AMPLIFY_KEY_PREFIX = 'CognitoIdentityServiceProvider.';

export interface DeletedAccount {
  /** The Cognito `sub`: every per-account key on this browser is named with it. */
  sub: string;
  /** Cognito usernames the account signed in with here (Amplify names its keys with them). */
  usernames?: readonly (string | null | undefined)[];
  passkeyUserHandle?: string | null;
}

export interface LocalDataDeps {
  local?: Storage | null;
  session?: Storage | null;
  deleteKeys?: (sub: string) => Promise<void>;
}

function storageOrNull(pick: () => Storage): Storage | null {
  try {
    return typeof window !== 'undefined' ? pick() : null;
  } catch {
    return null;
  }
}

function removeKeys(storage: Storage | null, matches: (key: string) => boolean): void {
  if (!storage) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key !== null && matches(key)) doomed.push(key);
    }
    for (const key of doomed) storage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Removes everything this browser keeps for a deleted account. Call after signing out (Amplify's own
 * keys go too). Other accounts on the browser keep theirs; the per-browser storage key that encrypts
 * history keys is not the account's and stays. Never throws.
 */
export async function clearDeletedAccountLocalData(account: DeletedAccount, deps: LocalDataDeps = {}): Promise<void> {
  const sub = account.sub?.trim();
  if (!sub) return;
  const local = deps.local !== undefined ? deps.local : storageOrNull(() => window.localStorage);
  const session = deps.session !== undefined ? deps.session : storageOrNull(() => window.sessionStorage);

  // Read before it is forgotten: the remembered entry names the Cognito username and passkey handle.
  let remembered: ReturnType<typeof loadRememberedAccounts>[number] | undefined;
  try {
    remembered = loadRememberedAccounts().find((a) => a.sub === sub);
    forgetRememberedAccount(sub);
  } catch {
    /* storage unavailable */
  }
  forgetReportedPasskeyLabel(account.passkeyUserHandle ?? remembered?.passkeyUserHandle);

  try {
    await (deps.deleteKeys ?? deleteLocalKeys)(sub);
  } catch {
    /* no key store on this browser */
  }
  resetSharedEncryptionState();

  const usernames = new Set(
    [sub, remembered?.username, ...(account.usernames ?? [])].filter((u): u is string => Boolean(u && u.trim()))
  );
  const isAmplifyKeyOfAccount = (key: string) =>
    key.startsWith(AMPLIFY_KEY_PREFIX) && [...usernames].some((u) => key.includes(`.${u}.`));
  removeKeys(local, (key) => key.includes(sub) || isAmplifyKeyOfAccount(key) || key === STORAGE_KEY_LAST_COORDS);
  removeKeys(session, (key) => key.includes(sub));
  clearCachedMediaPreviews();
}
