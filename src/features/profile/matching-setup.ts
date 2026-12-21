import type { InitialMatchingPreferences, MatchingProfileUpdateRequest } from 'onehook-api-client';

// Keep the initial filters in the same draft write as the choices they describe.
// Subsequent draft patches omit the limits so that completing setup on another device is safe.
export function matchingSetupFields(
  interestedIn: string[],
  limits: InitialMatchingPreferences = { minAge: 18, maxAge: 99, maxDistanceKm: 50 },
): Pick<MatchingProfileUpdateRequest, 'interestedIn' | 'initialPreferences'> {
  return {
    interestedIn: interestedIn.length ? interestedIn : undefined,
    initialPreferences: limits,
  };
}
