import { trackDeckPerformance } from '../../lib/analytics/analytics';

/** One sample for a visible network load. No query, location, card or account attributes. */
export function deckTiming(search: boolean, now = () => performance.now()) {
  const start = now();
  let end: number | undefined;
  let done = false;
  return {
    responded() { end ??= now(); },
    displayed(result: 'CARD' | 'EMPTY' | 'ERROR') {
      const paint = now();
      if (done || end == null || end < start || paint < end || paint - start > 120_000) return;
      done = true;
      trackDeckPerformance(search ? 'SEARCH' : 'DISCOVER', result, Math.round(end - start), Math.round(paint - start));
    },
    cancel() { done = true; },
  };
}
export type DeckTiming = ReturnType<typeof deckTiming>;
