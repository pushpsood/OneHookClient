/**
 * Where a signed-in member belongs, from the authoritative State read (`GET /state/{userId}`).
 *
 * Only two answers send someone to the onboarding wizard: State says ONBOARDING, or State has no
 * record for them (404: `UserRegistered` was missed or is late, and complete-onboarding seeds it).
 * Any other failed read (5xx, timeout, offline, a refused session) says nothing about onboarding, so
 * the member gets a retry screen. Treating such a failure as "not onboarded" sent existing members
 * into the wizard, which bounced them back to /app, which failed again: a redirect loop.
 *
 * The own-profile read (`GET /profile`, app/AppContent.tsx) follows the same rule: the app shell is
 * only mounted once State says the member is past onboarding, so a failed or missing profile there
 * gets the retry screen, never the wizard.
 */
import { UserState, type UserStateSnapshot } from '../types';
import { isNotFound } from './api-errors';

export type MemberDestination = 'loading' | 'onboarding' | 'app' | 'retry';

export function memberDestination(read: {
  userState: Pick<UserStateSnapshot, 'state'> | null | undefined;
  loading: boolean;
  error: unknown;
}): MemberDestination {
  const { userState, loading, error } = read;
  if (userState) return userState.state === UserState.ONBOARDING ? 'onboarding' : 'app';
  if (loading) return 'loading';
  if (isNotFound(error)) return 'onboarding';
  // A failure, or (never expected) neither data nor error: ask again rather than guess.
  return 'retry';
}
