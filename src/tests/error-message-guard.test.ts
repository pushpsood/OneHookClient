/**
 * Static guard: a caught error's `.message` is never shown as is.
 *
 * The Smithy SDK leaves `message` as the placeholder "UnknownError" on every OneHook error (the body
 * carries `error`, not `message`; lib/api-errors.ts). Showing `err.message` therefore put
 * "UnknownError" in front of members. The shared `errorMessage(err, fallback)` reads `error`, then
 * `message`, and never returns the placeholder, so it is the only way to turn an error into text.
 *
 * This scans the shipped source (not tests) for `<err>.message` where `<err>` is an error-named
 * variable (`err`, `error`, `e`, `ex`, or anything ending in `Error`). A use that only CLASSIFIES an
 * error (compares or pattern-matches the text and never shows it) is allowed when the line, or the
 * line above, carries `error-message-guard: <reason>`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = new URL('../', import.meta.url).pathname;
const ERROR_MESSAGE_USE = /(?<![\w.])(?:err|error|e|ex|\w*Error)\)?\??\.message\b/;
const ALLOW_MARKER = /error-message-guard:\s*\S{4,}/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) {
      if (name === 'tests' || name === 'generated' || name === 'node_modules') continue;
      out.push(...sourceFiles(abs));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)) {
      out.push(abs);
    }
  }
  return out;
}

/** The line with comments blanked out (line comments, and block comment lines starting with `*`). */
function codeOf(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('//')) return '';
  return line.replace(/\/\/.*$/, '');
}

export function offendersIn(file: string, text: string): string[] {
  const lines = text.split('\n');
  const out: string[] = [];
  lines.forEach((line, i) => {
    if (!ERROR_MESSAGE_USE.test(codeOf(line))) return;
    if (ALLOW_MARKER.test(line) || (i > 0 && ALLOW_MARKER.test(lines[i - 1]))) return;
    out.push(`${file}:${i + 1}: ${line.trim()}`);
  });
  return out;
}

describe('no raw error .message reaches the UI', () => {
  it('every error text goes through errorMessage(err, fallback)', () => {
    const offenders = sourceFiles(SRC_ROOT)
      .filter((f) => !f.endsWith(join('lib', 'api-errors.ts')))
      .flatMap((f) => offendersIn(relative(SRC_ROOT, f), readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('catches the shapes that used to show "UnknownError", and allows marked classification', () => {
    const caught = (code: string) => offendersIn('x.tsx', code).length;
    expect(caught("showToast(err instanceof Error ? err.message : 'Failed', 'error');")).toBe(1);
    expect(caught("setError(err?.message || 'Failed');")).toBe(1);
    expect(caught("showToast((err as Error)?.message || 'Failed');")).toBe(1);
    expect(caught('<p>{profileError.message}</p>')).toBe(1);
    expect(caught("showToast(errorMessage(err, 'Failed'), 'error');")).toBe(0);
    expect(caught('const m = message.messageId;')).toBe(0);
    expect(caught('// err.message is never shown')).toBe(0);
    expect(caught("// error-message-guard: classifies Cognito text\nif (err.message.includes('x')) {}")).toBe(0);
  });
});
