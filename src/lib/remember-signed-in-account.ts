/**
 * Keeps this browser's remembered-account entry (remembered-accounts.ts) in step with the signed-in
 * account: written after every sign-in, whatever the method, and refreshed when passkeys change.
 *
 * The passkey fields are filled in the background and best effort: a failed call leaves them as they
 * were, and sign-in never waits for or fails because of any of this.
 */
import type { SignedInAccount } from './cognito-auth';
import { getCognitoAuth } from './cognito-auth';
import { maskPhone, recordSignIn, updateRememberedAccount, loadRememberedAccounts, type RememberedAccount } from './remembered-accounts';
import { passkeyLabel, signalPasskeyUserDetails } from './passkey-user-details';
import { currentPasskeyLabel, type IdentityLookup } from './current-passkey-label';

/** The parts of the Cognito service this needs (tests pass a fake). */
export interface RememberAuth {
  getSignedInAccount(): Promise<SignedInAccount | null>;
  listPasskeys(): Promise<readonly unknown[]>;
  getPasskeyUserHandle(): Promise<{ userHandle: string; userName: string | null } | null>;
}

function defaultAuth(): RememberAuth | null {
  try {
    return getCognitoAuth();
  } catch {
    return null;
  }
}

/** Fills the entry's passkey user handle when it is not known yet. Never throws. */
export async function capturePasskeyUserHandle(sub: string, auth: RememberAuth | null = defaultAuth()): Promise<void> {
  if (!auth) return;
  const existing = loadRememberedAccounts().find((a) => a.sub === sub);
  if (!existing || existing.passkeyUserHandle) return;
  try {
    const handle = await auth.getPasskeyUserHandle();
    if (handle?.userHandle) updateRememberedAccount(sub, { passkeyUserHandle: handle.userHandle });
  } catch {
    /* best effort */
  }
}

/**
 * Records the signed-in account on this browser, then (in the same promise, but after the entry is
 * saved) learns whether it has a passkey and its WebAuthn user handle, and asks the password manager
 * to name the account's passkeys by its username and masked phone (passkey-user-details.ts; fire and
 * forget). Never throws; returns the entry as first saved, or null when there is no session.
 */
export async function rememberSignedInAccount(
  auth: RememberAuth | null = defaultAuth(),
  now: number = Date.now(),
  lookup?: IdentityLookup
): Promise<RememberedAccount | null> {
  if (!auth) return null;
  let account: SignedInAccount | null;
  try {
    account = await auth.getSignedInAccount();
  } catch {
    return null;
  }
  if (!account) return null;

  const entry = recordSignIn(
    {
      username: account.username,
      sub: account.sub,
      // Unknown values stay undefined so a stored value (e.g. the profile name) is kept.
      displayName: account.name ?? undefined,
      maskedPhone: maskPhone(account.phoneNumber) ?? undefined,
    },
    now
  );
  if (!entry) return null;

  await Promise.all([
    auth
      .listPasskeys()
      .then((credentials) => {
        updateRememberedAccount(account.sub, { hasPasskey: credentials.length > 0 });
      })
      .catch(() => undefined),
    capturePasskeyUserHandle(account.sub, auth),
  ]);
  const userHandle = loadRememberedAccounts().find((a) => a.sub === account.sub)?.passkeyUserHandle;
  // Named by the current username (Identity), never a stale one from the token.
  void currentPasskeyLabel(account, lookup).then((label) => signalPasskeyUserDetails(userHandle, label));
  return entry;
}

/**
 * The member chose a new username: rename the account's passkeys in the password manager now (WebAuthn
 * Signal API), instead of after the next sign-in with a refreshed token. Never throws.
 */
export async function passkeysFollowUsername(
  username: string,
  auth: RememberAuth | null = defaultAuth()
): Promise<void> {
  if (!auth || !username.trim()) return;
  try {
    const account = await auth.getSignedInAccount();
    if (!account) return;
    const userHandle = loadRememberedAccounts().find((a) => a.sub === account.sub)?.passkeyUserHandle;
    signalPasskeyUserDetails(userHandle, passkeyLabel({ username, maskedPhone: maskPhone(account.phoneNumber) }));
  } catch {
    /* best effort */
  }
}

/** Passkeys were added or removed in settings: keep `hasPasskey` right for the account. */
export function rememberPasskeyCount(sub: string | undefined, count: number): void {
  if (!sub) return;
  updateRememberedAccount(sub, { hasPasskey: count > 0 });
}

/** The profile name loaded in the app replaces whatever the ID token offered. */
export function rememberDisplayName(sub: string | undefined, name: string | undefined): void {
  const displayName = name?.trim();
  if (!sub || !displayName) return;
  const existing = loadRememberedAccounts().find((a) => a.sub === sub);
  if (existing && existing.displayName !== displayName) updateRememberedAccount(sub, { displayName });
}
