/**
 * After a member deletes their account, this browser stops offering it: the password manager is told
 * the account's passkeys are no longer accepted (passkey-user-details.ts), and its phone, email and
 * username leave the saved-identifier list (saved-password.ts). Best effort; never blocks or fails
 * the deletion.
 */
import { signalAccountPasskeysRemoved, type SignalDeps } from './passkey-user-details';
import { loadRememberedAccounts } from './remembered-accounts';
import { forgetSavedIdentifier } from './saved-password';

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
