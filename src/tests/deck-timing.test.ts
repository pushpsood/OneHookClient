import { describe, expect, it, vi } from 'vitest';
import { trackDeckPerformance } from '../lib/analytics/analytics';
import { deckTiming } from '../features/discovery/deck-timing';
vi.mock('../lib/analytics/analytics', () => ({ trackDeckPerformance: vi.fn() }));

describe('visible deck performance', () => {
  it('separates matching from hydration and never sends twice or for stale requests', () => {
    let clock = 5;
    const load = deckTiming(true, () => clock);
    clock += 24;
    load.responded();
    clock += 80;
    load.displayed('CARD');
    load.displayed('EMPTY');
    const stale = deckTiming(false, () => clock);
    stale.responded();
    stale.cancel();
    stale.displayed('ERROR');
    expect(trackDeckPerformance).toHaveBeenCalledTimes(1);
    expect(trackDeckPerformance).toHaveBeenCalledWith('SEARCH', 'CARD', 24, 104);
  });
});
