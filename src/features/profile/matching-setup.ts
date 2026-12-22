import type { MatchingProfileUpdateRequest } from 'onehook-api-client';

// Setup asks who to meet. Profile owns the starting limits and preserves older draft choices.
export function matchingSetupFields(interestedIn: string[]): Pick<MatchingProfileUpdateRequest, 'interestedIn'> {
  return { interestedIn: interestedIn.length ? interestedIn : undefined };
}
