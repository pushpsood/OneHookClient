import { sdkClient } from './sdk-client';

// Observation failures must never block browsing. No profile or invitation identifiers.
export function observeIntroductions(action: 'VISIBLE' | 'EXPANDED', position?: number) {
  if (position !== undefined && (position < 1 || position > 100)) return;
  void sdkClient.recordIntroductionOutcome({ action, position }).catch(() => undefined);
}

export function answerIntroduction(matchId: string, answer: 'YES' | 'NO') {
  return sdkClient.recordIntroductionOutcome({ action: 'FEEDBACK', matchId, answer });
}
