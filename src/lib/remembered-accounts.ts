/**
 * Accounts remembered on this browser, so a member can sign in with a passkey without typing their
 * phone number.
 *
 * Cognito's passkey sign-in (USER_AUTH with the WEB_AUTHN challenge) needs a USERNAME before it issues
 * the WebAuthn challenge, so there is no account picker on Cognito's side. After every sign-in this
 * browser keeps a small entry per account (Cognito username, display name, masked phone, whether the
 * account has a passkey and that passkey's WebAuthn user handle). The sign-in screen offers
 * "Continue as <name>" for the most recently used one.
 *
 * Only identifiers are stored, never tokens, codes or passwords: every write goes through
 * {@link sanitize}, which copies the known fields and drops everything else.
 */
import { fromBase64Url, toBase64Url } from './passkey-blob';
import { groupDigits, splitE164 } from './phone-numbers';

export const REMEMBERED_ACCOUNTS_KEY = 'oh.rememberedAccounts.v1';
/** At most this many accounts are kept, most recently used first. */
export const MAX_REMEMBERED_ACCOUNTS = 5;

export interface RememberedAccount {
  /** Cognito username (`cognito:username` ID token claim); the USERNAME for InitiateAuth. */
  username: string;
  sub: string;
  displayName: string | null;
  /** e.g. "+91 ••••• •8886"; null when the account has no phone number. */
  maskedPhone: string | null;
  hasPasskey: boolean;
  /** The account's WebAuthn user handle (base64url), as Cognito puts it in `user.id`. */
  passkeyUserHandle: string | null;
  /** Epoch ms of the last sign-in on this browser. */
  lastUsedAt: number;
  /**
   * "Forget" on the sign-in screen: the account is no longer offered there ("Continue as …"), but is
   * still known to the sign-in itself (its passkey is still tried for it, and a passkey picked from a
   * list still resolves to it). Cleared by the next sign-in to that account.
   */
  hiddenFromSignIn?: boolean;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

const text = (value: unknown, max = 256): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** A stored entry with only the known fields, or null when it is unusable. */
function sanitize(raw: unknown): RememberedAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const username = text(value.username, 128);
  const sub = text(value.sub, 128);
  if (!username || !sub) return null;
  const lastUsedAt = Number(value.lastUsedAt);
  return {
    username,
    sub,
    displayName: text(value.displayName, 80),
    maskedPhone: text(value.maskedPhone, 40),
    hasPasskey: value.hasPasskey === true,
    passkeyUserHandle: text(value.passkeyUserHandle, 256),
    lastUsedAt: Number.isFinite(lastUsedAt) && lastUsedAt > 0 ? lastUsedAt : 0,
    hiddenFromSignIn: value.hiddenFromSignIn === true,
  };
}

/** Most recently used first, one entry per account, at most {@link MAX_REMEMBERED_ACCOUNTS}. */
function normalise(list: readonly RememberedAccount[]): RememberedAccount[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .filter((account) => {
      if (seen.has(account.sub)) return false;
      seen.add(account.sub);
      return true;
    })
    .slice(0, MAX_REMEMBERED_ACCOUNTS);
}

export function loadRememberedAccounts(): RememberedAccount[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(REMEMBERED_ACCOUNTS_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return normalise(parsed.map(sanitize).filter((a): a is RememberedAccount => a !== null));
  } catch {
    return [];
  }
}

function saveRememberedAccounts(list: readonly RememberedAccount[]): RememberedAccount[] {
  const next = normalise(list.map(sanitize).filter((a): a is RememberedAccount => a !== null));
  const store = storage();
  try {
    if (next.length) store?.setItem(REMEMBERED_ACCOUNTS_KEY, JSON.stringify(next));
    else store?.removeItem(REMEMBERED_ACCOUNTS_KEY);
  } catch {
    /* storage full or blocked: the shortcut is a convenience only */
  }
  return next;
}

export type RememberedAccountPatch = Partial<Omit<RememberedAccount, 'username' | 'sub' | 'lastUsedAt'>>;

/**
 * Records a sign-in: creates or updates the account's entry and makes it the most recently used one.
 * Fields absent from the patch keep their stored values.
 */
export function recordSignIn(
  account: { username: string; sub: string } & RememberedAccountPatch,
  now: number = Date.now()
): RememberedAccount | null {
  const list = loadRememberedAccounts();
  const existing = list.find((a) => a.sub === account.sub);
  const defined = Object.fromEntries(Object.entries(account).filter(([, v]) => v !== undefined));
  const entry = sanitize({
    displayName: null,
    maskedPhone: null,
    hasPasskey: false,
    passkeyUserHandle: null,
    ...existing,
    ...defined,
    lastUsedAt: now,
    // Signing in to it again brings back its shortcut.
    hiddenFromSignIn: false,
  });
  if (!entry) return null;
  saveRememberedAccounts([entry, ...list.filter((a) => a.sub !== account.sub)]);
  return entry;
}

/**
 * Updates a remembered account without changing its place in the list. Does nothing when this browser
 * does not remember the account (it never re-creates a forgotten one).
 */
export function updateRememberedAccount(sub: string, patch: RememberedAccountPatch): RememberedAccount | null {
  const list = loadRememberedAccounts();
  const existing = list.find((a) => a.sub === sub);
  if (!existing) return null;
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const entry = sanitize({ ...existing, ...defined });
  if (!entry) return null;
  saveRememberedAccounts(list.map((a) => (a.sub === sub ? entry : a)));
  return entry;
}

/** Forgets an account on this browser, matched by `sub` or Cognito username. */
export function forgetRememberedAccount(subOrUsername: string): RememberedAccount[] {
  const list = loadRememberedAccounts();
  return saveRememberedAccounts(list.filter((a) => a.sub !== subOrUsername && a.username !== subOrUsername));
}

/** Remembered accounts that can sign in with a passkey, most recently used first. */
/** The "Continue as …" shortcuts: remembered passkey accounts not forgotten on the sign-in screen. */
export function passkeyAccounts(list: readonly RememberedAccount[]): RememberedAccount[] {
  return list.filter((a) => a.hasPasskey && !a.hiddenFromSignIn);
}

/**
 * "Forget on this browser" on the sign-in screen: hides the account's shortcut only. The sign-in still
 * knows it (see {@link RememberedAccount.hiddenFromSignIn}). A deleted account is removed instead
 * ({@link forgetRememberedAccount}).
 */
export function hideRememberedAccount(sub: string): RememberedAccount[] {
  return saveRememberedAccounts(
    loadRememberedAccounts().map((a) => (a.sub === sub ? { ...a, hiddenFromSignIn: true } : a))
  );
}

/**
 * The remembered account with a passkey that "Sign in" may try a passkey for, given the identifier
 * typed (E.164 phone or email), or null. Only the masked phone is stored (no full number, no email),
 * so a phone matches on {@link maskPhone} (calling code, number length and last four digits) and an
 * email never matches. Only an account remembered under a real Cognito username
 * ({@link isCognitoUsername}); its passkey sign-in uses that username, never what was typed.
 */
export function rememberedPasskeyAccountFor(
  identifier: string,
  accounts: readonly RememberedAccount[]
): RememberedAccount | null {
  const masked = identifier.startsWith('+') ? maskPhone(identifier) : null;
  if (!masked) return null;
  return accounts.find((a) => a.hasPasskey && a.maskedPhone === masked && isCognitoUsername(a.username)) ?? null;
}

/**
 * A OneHook Cognito username: 64 hex characters (Identity mints them; never the phone, email or `sub`).
 * Only such a remembered username may start a passkey sign-in on its own: it names an account this
 * browser already signed in to, so asking Cognito about it reveals nothing.
 */
export function isCognitoUsername(value: string | null | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

/** What the sign-in screen calls the account. */
export function accountLabel(account: RememberedAccount): string {
  return account.displayName ?? account.maskedPhone ?? 'your account';
}

/** "+919876548886" -> "+91 ••••• •8886": the calling code and the last four digits. */
export function maskPhone(e164: string | null | undefined): string | null {
  if (!e164) return null;
  const split = splitE164(e164);
  if (!split) return null;
  const { country, national } = split;
  const keep = Math.min(4, national.length);
  const masked = '•'.repeat(national.length - keep) + national.slice(national.length - keep);
  return `+${country.dialCode} ${groupDigits(masked, country.dialCode)}`;
}

/** One spelling of a base64 / base64url value, so stored and asserted user handles compare equal. */
export function normalizeUserHandle(value: string): string {
  return value.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function userHandleToBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  return toBase64Url(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

/**
 * `user.id` / `user.name` from a Cognito StartWebAuthnRegistration response
 * (`{ CredentialCreationOptions: { user: { id, name } } }`), or null when it is not there.
 */
export function userHandleFromCreationOptions(
  response: unknown
): { userHandle: string; userName: string | null } | null {
  const options = (response as { CredentialCreationOptions?: unknown } | null)?.CredentialCreationOptions;
  // Cognito returns a JSON document; tolerate it arriving as a string too.
  let parsed: unknown = options;
  if (typeof options === 'string') {
    try {
      parsed = JSON.parse(options);
    } catch {
      return null;
    }
  }
  const user = (parsed as { user?: { id?: unknown; name?: unknown } } | null)?.user;
  const id = text(user?.id, 256);
  if (!id) return null;
  return { userHandle: normalizeUserHandle(id), userName: text(user?.name, 128) };
}

const COGNITO_USERNAME = /^[A-Za-z0-9._@+-]{1,128}$/;

/** The user handle's bytes as a Cognito username, or null when they are not one. */
export function usernameFromUserHandle(userHandle: string): string | null {
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(normalizeUserHandle(userHandle)));
    return COGNITO_USERNAME.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export type PasskeyAccountResolution =
  | { kind: 'remembered'; username: string; account: RememberedAccount }
  /** Not remembered here: the backend maps this account id to its Cognito username. */
  | { kind: 'account_id'; sub: string }
  | { kind: 'unknown' };

/**
 * Which account a passkey belongs to, from the user handle of a discoverable assertion. Cognito's
 * passkey user handle is the account id (`sub`) as UTF-8 text, and Cognito does not accept the `sub`
 * as USERNAME. So: (1) a remembered account with that handle or `sub`, else (2) the account id, for
 * `POST /identity/auth/passkey-account` to resolve, else (3) unknown (no handle, or not an account
 * id), and the member is asked for their phone number.
 */
export function resolvePasskeyAccount(
  userHandle: string | null,
  accounts: readonly RememberedAccount[]
): PasskeyAccountResolution {
  if (!userHandle) return { kind: 'unknown' };
  const handle = normalizeUserHandle(userHandle);
  const account = accounts.find((a) => a.passkeyUserHandle && normalizeUserHandle(a.passkeyUserHandle) === handle);
  if (account) return { kind: 'remembered', username: account.username, account };
  const decoded = usernameFromUserHandle(handle);
  if (!decoded) return { kind: 'unknown' };
  // A remembered account with that id maps to its username; an unknown id is NOT a username
  // (InitiateAuth treats it as an unknown account), so the backend resolves it.
  const bySub = accounts.find((a) => a.sub === decoded || a.username === decoded);
  if (bySub) return { kind: 'remembered', username: bySub.username, account: bySub };
  if (ACCOUNT_ID.test(decoded)) return { kind: 'account_id', sub: decoded };
  return { kind: 'unknown' };
}

const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
