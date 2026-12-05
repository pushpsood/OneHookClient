/**
 * The sign-in code step takes either the one-time code we sent or the account password, in one box.
 * Every valid password contains a letter and a symbol (lib/account-setup.ts `passwordError`), so an
 * all-digit entry can only be the code. Pure, so the rule is unit-tested without rendering.
 */
export type SignInSecret =
  | { kind: 'empty' }
  /** The one-time code, with any spaces removed. */
  | { kind: 'code'; code: string }
  /** The password exactly as typed (not trimmed). */
  | { kind: 'password'; password: string };

/** Classifies what was typed into "Code or password". */
export function classifySignInSecret(value: string): SignInSecret {
  const trimmed = value.trim();
  if (!trimmed) return { kind: 'empty' };
  const compact = trimmed.replace(/\s+/g, '');
  if (/^[0-9]+$/.test(compact)) return { kind: 'code', code: compact };
  return { kind: 'password', password: value };
}

/**
 * Whether the box should show its contents: while it is empty or holds only digits (and spaces) it is
 * a code, which is shown; anything else may be a password, which is masked.
 */
export function showsSignInSecretAsCode(value: string): boolean {
  return /^[0-9\s]*$/.test(value);
}
