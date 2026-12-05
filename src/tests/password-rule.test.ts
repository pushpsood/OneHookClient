import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { passwordError, PASSWORD_MIN_LENGTH, PASSWORD_RULES_COPY } from '../lib/account-setup';

/**
 * Passwords need 12+ characters with a letter, a number and a symbol, the same rule as iOS and the
 * backend (the user pool, OneHookBackend infra/stacks/shared-stack.ts `passwordPolicy`, enforces the
 * length, a number and a symbol; Cognito has no "any letter" rule, so the client adds it).
 * `passwordError` in lib/account-setup.ts is the one copy of that rule; a screen
 * with its own weaker check (the sign-in "set password" form once accepted 8 characters) lets a member
 * submit a password Cognito then rejects.
 */
const ROOT = new URL('../', import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'tests' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('password rule', () => {
  it('12+ characters with a letter, a number and a symbol', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(PASSWORD_RULES_COPY).toBe('At least 12 characters, with a letter, a number and a symbol.');
    expect(passwordError('short-1', 'short-1')).not.toBeNull();
    expect(passwordError('twelvechars1', 'twelvechars1')).not.toBeNull();
    expect(passwordError('twelve-chars', 'twelve-chars')).not.toBeNull();
    expect(passwordError('1234-5678-90', '1234-5678-90')).not.toBeNull();
    expect(passwordError('twelve-chars1', 'twelve-chars1')).toBeNull();
  });

  it('is checked only by lib/account-setup.ts (no screen has its own length check)', () => {
    const offenders = sources(ROOT)
      .filter((file) => !file.endsWith('lib/account-setup.ts'))
      .filter((file) => /\b(password|newPassword)\.length\s*[<>]=?\s*\d/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));
    expect(offenders).toEqual([]);
  });
});
