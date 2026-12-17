// @vitest-environment jsdom
/**
 * The appeal ticket is opaque (OneHookBackend packages/identity/README.md "Ban ledger and appeals";
 * lib/account-restricted.ts): the app passes it back unchanged and decides account vs ban-ledger number
 * from `subjectKind` only. This fails if anything in the app reads the ticket:
 *
 *  - statically: no source file outside src/tests splits, slices, base64-decodes or JSON-parses a value
 *    named like a ticket;
 *  - at runtime: taking the RegisterPhone refusal, the sign-in refusal, the location-state round trip and
 *    rendering the restricted screen never call `split`, `atob`, `JSON.parse` or `TextDecoder` on the
 *    ticket or its payload, and a ticket whose payload contradicts `subjectKind` loses.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { AccountRestricted } from '../components/auth/AccountRestricted';
import { AppealsApi } from '../api/appeals';
import { ACCOUNT_RESTRICTED_COPY as COPY, registrationRestriction, restrictedLocationState, restrictionFromLocationState } from '../lib/account-restricted';
import * as accountRestricted from '../lib/account-restricted';
import { signInRestriction } from '../lib/existing-account';

/** src/, from the repo root vitest runs in. */
const SRC = join(process.cwd(), 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'tests' ? [] : sourceFiles(path);
    return /\.(ts|tsx|js|jsx|mjs)$/.test(name) ? [path] : [];
  });
}

/** Ways to look inside a value named like a ticket. */
const TICKET_DECODING: RegExp[] = [
  /ticket\w*(\?\.|\.)\s*(split|substring|slice|indexOf|lastIndexOf)\s*\(/i,
  /\b(atob|btoa|decodeURIComponent|JSON\.parse|base64\w*|fromBase64\w*|decode\w*)\s*\([^)]*ticket/i,
  /Buffer\.from\s*\([^)]*ticket/i,
];

const b64url = (s: string) => btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const PAYLOAD = b64url(JSON.stringify({ v: 1, p: 'appeal', s: `ledger:${'f'.repeat(64)}`, e: Date.now() + 1_800_000 }));
/** Shaped like Identity's ticket, its payload naming a ban-ledger subject. */
const TICKET = `${PAYLOAD}.bWFj`;
const toStd = (s: string) => s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
/** The payload's JSON, as a decoder would get it. */
const DECODED = atob(toStd(PAYLOAD) + '='.repeat((4 - (toStd(PAYLOAD).length % 4)) % 4));

describe('nothing in the app parses the appeal ticket', () => {
  it('no source file decodes a ticket, and the old decoder is gone', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      text.split('\n').forEach((line, i) => {
        if (!/ticket/i.test(line)) return;
        for (const pattern of TICKET_DECODING) {
          if (pattern.test(line)) offenders.push(`${relative(SRC, file)}:${i + 1}: ${line.trim()}`);
        }
      });
      if (text.includes('appealTicketSubject')) offenders.push(`${relative(SRC, file)}: appealTicketSubject`);
    }
    expect(offenders).toEqual([]);
    expect('appealTicketSubject' in accountRestricted).toBe(false);
  });

  describe('at runtime', () => {
    beforeAll(() => {
      window.scrollTo = (() => undefined) as typeof window.scrollTo;
      if (typeof globalThis.ResizeObserver === 'undefined') {
        globalThis.ResizeObserver = class {
          observe() {}
          unobserve() {}
          disconnect() {}
        } as unknown as typeof ResizeObserver;
      }
    });

    afterEach(() => {
      cleanup();
      vi.restoreAllMocks();
    });

    /** Spies on every way to look inside the ticket; returns the calls that touched it. */
    function watchTicket() {
      const split = vi.spyOn(String.prototype, 'split');
      const atob = vi.spyOn(globalThis, 'atob');
      const parse = vi.spyOn(JSON, 'parse');
      const decoder = vi.spyOn(TextDecoder.prototype, 'decode');
      return () => [
        ...split.mock.contexts.filter((self) => String(self).includes(PAYLOAD)).map(() => 'split'),
        ...atob.mock.calls.filter(([arg]) => toStd(String(arg)).startsWith(toStd(PAYLOAD))).map(() => 'atob'),
        ...parse.mock.calls.filter(([arg]) => arg === DECODED).map(() => 'JSON.parse'),
        ...decoder.mock.calls.map(() => 'TextDecoder'),
      ];
    }

    it('the refusals and the location-state round trip pass the ticket through untouched', () => {
      const touched = watchTicket();
      const sdkError = Object.assign(new Error('UnknownError'), {
        $metadata: { httpStatusCode: 403 },
        error: 'Restricted',
        code: 'ACCOUNT_BANNED',
        appealTicket: TICKET,
        subjectKind: 'USER',
      });
      const fromRegistration = registrationRestriction(sdkError);
      expect(fromRegistration).toEqual({ state: 'BANNED', ticket: TICKET, subject: 'account', source: 'registration' });
      const fromSignIn = signInRestriction(new Error(`PreTokenGeneration failed with error ACCOUNT_BANNED;ticket=${TICKET}.`));
      expect(fromSignIn).toMatchObject({ ticket: TICKET, subject: 'account' });
      expect(restrictionFromLocationState(restrictedLocationState(fromRegistration!))).toEqual(fromRegistration);
      expect(touched()).toEqual([]);
    });

    it('the restricted screen shows what subjectKind says and never reads the ticket', async () => {
      vi.spyOn(AppealsApi, 'status').mockResolvedValue({
        state: 'BANNED',
        canAppeal: true,
        openAppeal: false,
        subjectKind: 'USER',
        $metadata: {},
      } as never);
      const touched = watchTicket();
      render(
        <MemoryRouter>
          <AccountRestricted restriction={{ state: 'BANNED', ticket: TICKET, subject: 'account', source: 'registration' }} onVerify={() => undefined} />
        </MemoryRouter>
      );
      await act(async () => undefined);
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(COPY.bannedTitle);
      expect(screen.getByRole('button', { name: COPY.deleteData })).toBeTruthy();
      expect(touched()).toEqual([]);
    });
  });
});
