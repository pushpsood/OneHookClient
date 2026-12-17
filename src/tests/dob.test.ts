import { describe, it, expect } from 'vitest';
import {
  ageOn,
  validateDob,
  latestAllowedDob,
  onboardingGateMessage,
  DOB_PERMANENT_BODY,
} from '../utils/dob';

const TODAY = new Date(Date.UTC(2026, 9, 27)); // 2026-10-27

describe('date of birth', () => {
  it('computes completed years, including leap-day birthdays', () => {
    expect(ageOn('1990-05-17', TODAY)).toBe(36);
    expect(ageOn('2000-02-29', new Date(Date.UTC(2025, 1, 28)))).toBe(24);
    expect(ageOn('2000-02-29', new Date(Date.UTC(2025, 2, 1)))).toBe(25);
    expect(ageOn('1990-02-30', TODAY)).toBeNull();
    expect(ageOn('17/05/1990', TODAY)).toBeNull();
  });

  it('accepts adults only, exactly from the 18th birthday', () => {
    expect(validateDob('2008-10-27', TODAY)).toBeNull();
    expect(validateDob('2008-10-28', TODAY)).toBe('OneHook is for adults (18+) only.');
    expect(validateDob('', TODAY)).toMatch(/enter your date of birth/);
    expect(validateDob('1890-01-01', TODAY)).toMatch(/check the year/);
    expect(latestAllowedDob(TODAY)).toBe('2008-10-27');
  });

  // Audit #28: every date-of-birth picker stops at today in UTC minus 18 years (iOS/Android DobPolicy).
  describe('the latest selectable date: today in UTC minus 18 years', () => {
    const at = (iso: string) => new Date(iso);

    it('is the same UTC day whatever the time of day (and so whatever the browser zone)', () => {
      // 00:30 UTC: still 26 October in New York, already 27 October in UTC.
      expect(latestAllowedDob(at('2026-10-27T00:30:00Z'))).toBe('2008-10-27');
      // 23:30 UTC: already 28 October in Kolkata, still 27 October in UTC.
      expect(latestAllowedDob(at('2026-10-27T23:30:00Z'))).toBe('2008-10-27');
      // 18:30 UTC is midnight in Kolkata: the UTC day, not the local one, decides.
      expect(latestAllowedDob(at('2026-10-27T18:30:00Z'))).toBe('2008-10-27');
    });

    it('exactly 18 in UTC is allowed; one day short is not', () => {
      for (const now of [at('2026-10-27T00:30:00Z'), at('2026-10-27T23:30:00Z')]) {
        const max = latestAllowedDob(now);
        expect(max).toBe('2008-10-27');
        expect(ageOn(max, now)).toBe(18);
        expect(validateDob(max, now)).toBeNull();
        expect(ageOn('2008-10-28', now)).toBe(17);
        expect(validateDob('2008-10-28', now)).toBe('OneHook is for adults (18+) only.');
      }
    });

    it('on 29 February it is 28 February 18 years back (18 on the day), never 1 March', () => {
      const leapDay = at('2028-02-29T12:00:00Z');
      expect(latestAllowedDob(leapDay)).toBe('2010-02-28');
      expect(validateDob('2010-02-28', leapDay)).toBeNull();
      expect(validateDob('2010-03-01', leapDay)).toBe('OneHook is for adults (18+) only.');
      // The days either side of 29 February are unaffected.
      expect(latestAllowedDob(at('2026-02-28T12:00:00Z'))).toBe('2008-02-28');
      expect(latestAllowedDob(at('2026-03-01T00:00:00Z'))).toBe('2008-03-01');
    });
  });

  it('warns that the date is effectively permanent', () => {
    expect(DOB_PERMANENT_BODY).toMatch(/can never be changed/);
    expect(DOB_PERMANENT_BODY).toMatch(/support/);
  });

  it('maps the onboarding gate codes', () => {
    expect(onboardingGateMessage('BIRTH_DATE_REQUIRED: Add your date of birth')).toMatch(
      /date of birth/
    );
    expect(onboardingGateMessage('PROFILE_REQUIRED: Create your profile')).toMatch(/not saved/);
    expect(onboardingGateMessage('PROFILE_CHECK_UNAVAILABLE: x')).toMatch(/could not check/);
    expect(onboardingGateMessage('Your sign-in credentials are not fully set up')).toBeNull();
  });
});
