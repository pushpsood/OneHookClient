import { sdkClient } from './sdk-client';
import { UserPreferences } from '../types';

/**
 * Matching preferences wrapper (`/matching/{userId}/preferences`).
 *
 * A Matching route: only called while the member's matching is ON. The ordinary PUT replaces the stored
 * preferences (fields left out are cleared), so callers send the full current set with their change
 * merged in (see `usePreferences`). `hidePastHooks` is INFINITY-only: the server answers 403
 * PREMIUM_REQUIRED to turn it on on another tier and ignores it after a downgrade.
 */
export const PreferencesApi = {
  activation: (abortSignal: AbortSignal) => sdkClient.getMatchingActivation({}, { abortSignal }),
  setIntroductions: (userId: string, ready: boolean, goal?: string, priorities?: string[], required = false) =>
    sdkClient.updatePreferences({
      userId,
      readyForIntroductions: ready,
      datingGoal: ready ? goal : undefined,
      datingGoalMode: ready ? (!goal || goal === 'EXPLORING' ? 'OPEN' : required ? 'REQUIRED' : 'PREFERRED') : undefined,
      importantPreferences: ready ? priorities : undefined,
    }),
  get: async (userId: string, abortSignal?: AbortSignal): Promise<UserPreferences> => {
    const prefs = abortSignal
      ? await sdkClient.getPreferences({ userId }, { abortSignal })
      : await sdkClient.getPreferences({ userId });
    return prefs as unknown as UserPreferences;
  },

  upsert: async (userId: string, prefs: Partial<UserPreferences>) => {
    // Ordinary edits must never change the separate opt-in or send back read-only fields.
    const {
      currentSuggestion: _readOnly,
      readyUntil: _until,
      datingGoal: _goal,
      datingGoalMode: _mode,
      importantPreferences: _priorities,
      userId: _ignored,
      ...fields
    } = prefs;
    void _readOnly;
    void _ignored;
    return sdkClient.updatePreferences({ ...fields, userId });
  },
};
