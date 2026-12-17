// @vitest-environment jsdom
/**
 * Audit #28 (web): every date-of-birth input stops at today in UTC minus 18 years, the same maximum as
 * iOS and Android (DobPolicy.latestAllowed), because UTC is the only age clock. The one date input in the
 * app is components/onboarding/DateOfBirthField.tsx, used by onboarding (OnboardingWizard) and by the
 * profile's one-time real date (ChatProfileCard); this pins both facts and the rendered bounds. The
 * server's 400 AGE_REQUIREMENT_NOT_MET handling is covered in onboarding-routing-and-gates.test.tsx.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DateOfBirthField } from '../components/onboarding/DateOfBirthField';

/** src/, from the repo root vitest runs in. */
const SRC = join(process.cwd(), 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'tests' ? [] : sourceFiles(path);
    return /\.(tsx|jsx)$/.test(name) ? [path] : [];
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderField() {
  render(<DateOfBirthField value="" onChange={() => undefined} confirmed={false} onConfirmedChange={() => undefined} />);
  return screen.getByLabelText('Date of birth *') as HTMLInputElement;
}

describe('the date-of-birth input stops at 18 in UTC', () => {
  it('is the only date input, and onboarding and the profile both use it', () => {
    const dateInputs = sourceFiles(SRC)
      .filter((file) => /type=["']date["']|type:\s*["']date["']/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file));
    expect(dateInputs).toEqual(['components/onboarding/DateOfBirthField.tsx']);
    for (const user of ['components/onboarding/OnboardingWizard.tsx', 'features/profile/ChatProfileCard.tsx']) {
      expect(readFileSync(join(SRC, user), 'utf8')).toMatch(/<DateOfBirthField\b/);
    }
  });

  it.each([
    ['00:30 UTC (the day before in New York)', '2026-10-27T00:30:00Z'],
    ['23:30 UTC (the day after in Kolkata)', '2026-10-27T23:30:00Z'],
  ])('at %s the last selectable day is today in UTC minus 18 years', (_label, now) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    const input = renderField();
    expect(input.max).toBe('2008-10-27');
    expect(input.min).toBe('1906-01-01');
  });

  it('on 29 February the last day is 28 February 18 years back', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2028-02-29T12:00:00Z'));
    expect(renderField().max).toBe('2010-02-28');
  });

  it('a typed date one day short of 18 in UTC is refused; exactly 18 is accepted', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-27T23:30:00Z'));
    let value = '2008-10-28';
    const { rerender } = render(
      <DateOfBirthField value={value} onChange={(v) => (value = v)} confirmed={false} onConfirmedChange={() => undefined} />
    );
    fireEvent.blur(screen.getByLabelText('Date of birth *'));
    expect(screen.getByText('OneHook is for adults (18+) only.')).toBeTruthy();
    rerender(<DateOfBirthField value="2008-10-27" onChange={() => undefined} confirmed={false} onConfirmedChange={() => undefined} />);
    expect(screen.queryByText('OneHook is for adults (18+) only.')).toBeNull();
    expect(screen.getByText(/You will appear as/).textContent).toContain('18');
  });
});
