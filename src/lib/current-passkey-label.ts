/**
 * The label a passkey is saved under ("pushp · +91 ••••• •5404"), from the member's CURRENT username.
 *
 * The ID token's `preferred_username` lags a username change: Cognito's copy is updated asynchronously,
 * and the token keeps the old value until it is refreshed. A passkey created (or renamed) from the token
 * right after the member chose a username was saved under the old one. Identity's `GET /identity/user/{id}`
 * is the source of truth, so the label is built from it, falling back to the token when it can't be read.
 */
import type { SignedInAccount } from './cognito-auth';
import { passkeyLabel } from './passkey-user-details';
import { maskPhone } from './remembered-accounts';

export interface CurrentIdentity {
  username?: string | null;
  phoneNumber?: string | null;
}

/** Reads the member's own Identity record (tests pass a fake). Loaded lazily: identity.ts needs auth. */
export type IdentityLookup = (sub: string) => Promise<CurrentIdentity>;

const defaultLookup: IdentityLookup = async (sub) => {
  const { IdentityApi } = await import('../api/identity');
  const user = await IdentityApi.getUser(sub);
  return { username: user.username, phoneNumber: user.phoneNumber };
};

/** The passkey label for `account`, from its current username and phone. Never throws. */
export async function currentPasskeyLabel(
  account: SignedInAccount | null | undefined,
  lookup: IdentityLookup = defaultLookup
): Promise<string | null> {
  if (!account) return null;
  let username = account.preferredUsername ?? null;
  let phone = account.phoneNumber ?? null;
  try {
    const current = await lookup(account.sub);
    if (current.username?.trim()) username = current.username.trim();
    if (current.phoneNumber?.trim()) phone = current.phoneNumber.trim();
  } catch {
    // Identity unreachable: the token's values are the best we have.
  }
  return passkeyLabel({ username, maskedPhone: maskPhone(phone) });
}
