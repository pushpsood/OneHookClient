/**
 * Saved OneHook passwords through the Credential Management API (`PasswordCredential`: Chrome, Edge
 * and other Chromium browsers; Safari and Firefox don't have it and rely on the form markup in
 * lib/password-autofill.ts instead).
 *
 * A member has one password whichever identifier they sign in with (phone number, email or username),
 * so a saved password is used with the identifier the member typed, whatever username it was saved
 * under. One-time codes are all digits and every OneHook password has a letter (lib/account-setup.ts
 * `passwordError`), so an entry without a letter is never saved and never used as a saved password.
 */
import { classifySignInSecret } from './sign-in-secret';

/** `PasswordCredential` as Chromium has it; it is not in TypeScript's DOM typings. */
type PasswordCredentialConstructor = new (data: { id: string; password: string; name?: string }) => Credential;

function passwordCredentialConstructor(): PasswordCredentialConstructor | null {
  if (typeof window === 'undefined' || !('PasswordCredential' in window)) return null;
  const ctor = (window as unknown as { PasswordCredential?: unknown }).PasswordCredential;
  return typeof ctor === 'function' ? (ctor as PasswordCredentialConstructor) : null;
}

/** Whether a sign-in secret may be a saved password: classified as a password and holding a letter. */
export function isSavablePassword(value: string): boolean {
  return classifySignInSecret(value).kind === 'password' && /\p{L}/u.test(value);
}

/** Whether this browser can hand over a saved password (Credential Management API for passwords). */
export function canGetSavedPassword(): boolean {
  return (
    passwordCredentialConstructor() !== null &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.get === 'function'
  );
}

/**
 * Asks the browser for a saved onehook.club password (it shows its account chooser). Returns the
 * password and the identifier it was saved under, or null when the member cancels, nothing is saved,
 * the API is missing or it fails. Sign-in uses the identifier the member TYPED (the saved `id` may be
 * another identifier of the same account); `id` only decides whether to also save it under that one.
 */
export async function getSavedPassword(): Promise<{ id: string; password: string } | null> {
  if (!canGetSavedPassword()) return null;
  try {
    const credential = (await navigator.credentials.get({
      password: true,
      mediation: 'required',
    } as CredentialRequestOptions)) as { id?: unknown; password?: unknown } | null;
    const password = credential?.password;
    // A digits-only entry is a one-time code saved by mistake, not a password.
    if (typeof password !== 'string' || !isSavablePassword(password)) return null;
    const id = typeof credential?.id === 'string' ? credential.id : '';
    noteSavedIdentifier(id);
    return { id, password };
  } catch {
    return null;
  }
}

/**
 * Offers to save a password the member typed and just signed in with (or set), under `id`. Fire and
 * forget: returns at once, never throws, and does nothing for a one-time code, an empty id or a
 * browser without `PasswordCredential`.
 */
export function offerToSavePassword(id: string, password: string, options: { force?: boolean } = {}): void {
  if (!id || !isSavablePassword(password)) return;
  // An identifier already saved in this browser isn't offered again (unless a new password replaces it).
  if (!options.force && isSavedIdentifier(id)) return;
  const PasswordCredential = passwordCredentialConstructor();
  if (!PasswordCredential || typeof navigator.credentials?.store !== 'function') return;
  try {
    void navigator.credentials
      .store(new PasswordCredential({ id, password, name: 'OneHook' }))
      .then(() => noteSavedIdentifier(id))
      .catch(() => undefined);
  } catch {
    // Not allowed here (e.g. an insecure context): the browser simply doesn't offer to save.
  }
}

// ── Identifiers known to be saved in this browser ──────────────────────────────────────────────────
// Browsers can't list saved passwords, so the app remembers which identifiers (phone, email or
// username, normalised; never a password) it saved or saw picked, so it doesn't offer the same again
// and can suggest them on the sign-in screen (components/auth/Login.tsx).

const SAVED_IDS_KEY = 'oh.savedPasswordUsernames.v1';

/** Compares identifiers loosely: case, and spaces / dashes / brackets in a phone number, don't count. */
export function normalizeIdentifier(id: string): string {
  const lowered = id.trim().toLowerCase();
  if (lowered.includes('@')) return lowered;
  const compact = lowered.replace(/[\s\-().]/g, '');
  return /^\+?\d+$/.test(compact) ? compact : lowered;
}

/** The stored list, most recent first, de-duplicated. Older builds stored it sorted; read as is. */
function savedIdList(): string[] {
  try {
    const raw = window.localStorage.getItem(SAVED_IDS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return [...new Set(list.filter((x): x is string => typeof x === 'string' && x !== ''))];
  } catch {
    return [];
  }
}

/**
 * Identifiers (normalised phone numbers, emails and usernames) this browser is known to have a saved
 * OneHook password for, most recently saved or picked first. Never passwords.
 */
export function savedIdentifiers(): string[] {
  return savedIdList();
}

export type IdentifierKind = 'phone' | 'email' | 'username';

/**
 * Which sign-in tab an identifier belongs to: a phone number is all digits with an optional leading +
 * (spaces, dashes, brackets and dots allowed, as {@link normalizeIdentifier} drops them), an email has
 * an @, and anything else is a username.
 */
export function identifierKind(id: string): IdentifierKind {
  const normalized = normalizeIdentifier(id);
  if (normalized.includes('@')) return 'email';
  return /^\+?\d+$/.test(normalized) ? 'phone' : 'username';
}

export function isSavedIdentifier(id: string): boolean {
  return !!id && savedIdList().includes(normalizeIdentifier(id));
}

export function noteSavedIdentifier(id: string): void {
  if (!id) return;
  try {
    const normalized = normalizeIdentifier(id);
    if (!normalized) return;
    // Most recent first: a known identifier moves to the front.
    const list = [normalized, ...savedIdList().filter((x) => x !== normalized)];
    window.localStorage.setItem(SAVED_IDS_KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable: at worst the browser offers to save once more.
  }
}

/** Drops an identifier from the list (e.g. one of a deleted account). Never throws. */
export function forgetSavedIdentifier(id: string): void {
  if (!id) return;
  try {
    const normalized = normalizeIdentifier(id);
    if (!normalized) return;
    const current = savedIdList();
    if (!current.includes(normalized)) return;
    const list = current.filter((x) => x !== normalized);
    if (list.length) window.localStorage.setItem(SAVED_IDS_KEY, JSON.stringify(list));
    else window.localStorage.removeItem(SAVED_IDS_KEY);
  } catch {
    // Storage unavailable: nothing to forget.
  }
}
