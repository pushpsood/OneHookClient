// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import * as analytics from '../lib/analytics/analytics';
import { MatchingApi } from '../api/matching';
import { ProfileApi } from '../api/profile';
import { ApiError } from '../lib/api-client';
import { useCandidates } from '../hooks/use-api';
import { canDiscover, hasDiscoveryAccess } from '../lib/app-mode';
import { SubscriptionTier } from '../types';

/**
 * Discover on the web is Infinity only (the server refuses the deck to other tiers from a browser,
 * 403 PREMIUM_REQUIRED). The web never asks for it below Infinity, and if it holds a stale Infinity
 * tier (a downgrade) the refusal makes it re-read the state, which moves it to the locked preview,
 * instead of showing an error.
 */
describe('Discover on the web: Infinity only', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('below Infinity the deck is never requested', () => {
    for (const tier of [SubscriptionTier.MUST, SubscriptionTier.SUPER]) {
      const state = { subscriptionTier: tier, matching: { status: 'ON' as const, generation: 1 } };
      expect(hasDiscoveryAccess(state)).toBe(false);
      expect(canDiscover(state as never)).toBe(false);
    }
    const discover = vi.spyOn(MatchingApi, 'discover');
    renderHook(() => useCandidates({ lat: 19.07, lon: 72.87 }, { enabled: false }));
    expect(discover).not.toHaveBeenCalled();
  });

  it("the server's refusal re-reads the state instead of showing an error", async () => {
    vi.spyOn(MatchingApi, 'discover').mockRejectedValue(
      new ApiError('Discover on the web requires an Infinity membership.', 403, 'PREMIUM_REQUIRED'),
    );
    const onRefused = vi.fn();
    const { result } = renderHook(() => useCandidates({ lat: 19.07, lon: 72.87 }, { enabled: true, onRefused }));
    await waitFor(() => expect(onRefused).toHaveBeenCalledTimes(1));
    expect(result.current.error).toBeNull();
  });

  it('shows the ranked first card promptly and discards late profiles after clearing search', async () => {
    const track = vi.spyOn(analytics, 'trackDeckPerformance').mockImplementation(() => undefined);
    const page = (...ids: string[]) => ({
      candidates: ids.map(userId => ({ userId, distanceKm: 1, score: 0.8,
        matchFinder: 'MR_ONEHOOK' as const, matchFinderLabel: 'Mr OneHook', reasoning: 'Related to your search' })),
      count: ids.length, algorithm: 'SemanticSearch-v1',
    });
    const discover = vi.spyOn(MatchingApi, 'discover')
      .mockResolvedValueOnce(page('first', 'late'))
      .mockResolvedValueOnce(page('ordinary'));
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    vi.spyOn(ProfileApi, 'getMatching').mockImplementation(async userId => {
      if (userId === 'late') await delayed;
      return { userId, displayName: userId, bio: 'Mountain trails', interests: [] };
    });
    const { result, rerender } = renderHook((topics: string[]) =>
      useCandidates({ lat: 20, lon: 70 }, { enabled: true, topics, visible: true }), { initialProps: ['hiking'] });
    await waitFor(() => expect(result.current.candidates.map(c => c.id)).toEqual(['first']));
    expect(result.current.loading).toBe(false);
    expect(discover).toHaveBeenCalledWith(20, 70, 'ALL', ['hiking']);
    expect(track).not.toHaveBeenCalled();
    const search = result.current.timing;
    expect(search).toBeDefined();
    search?.displayed('CARD');
    expect(track).toHaveBeenCalledWith('SEARCH', 'CARD', expect.any(Number), expect.any(Number));
    rerender([]);
    expect(result.current.candidates).toHaveLength(0);
    await waitFor(() => expect(result.current.candidates.map(c => c.id)).toEqual(['ordinary']));
    await act(async () => { finish(); await delayed; });
    expect(result.current.candidates.map(c => c.id)).toEqual(['ordinary']);
    search?.displayed('ERROR');
    result.current.timing?.displayed('CARD');
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).toHaveBeenLastCalledWith('DISCOVER', 'CARD', expect.any(Number), expect.any(Number));
    expect(discover).toHaveBeenCalledTimes(2);
  });

  it('skips unavailable cards during hydration without a preflight or a swipe', async () => {
    const discover = vi.spyOn(MatchingApi, 'discover').mockResolvedValue({
      candidates: ['gone', 'available'].map(userId => ({ userId, distanceKm: 1, score: 0.8 })),
      count: 2, algorithm: 'Discover',
    } as Awaited<ReturnType<typeof MatchingApi.discover>>);
    const read = vi.spyOn(ProfileApi, 'getMatching').mockImplementation(async userId => {
      if (userId === 'gone') throw { $metadata: { httpStatusCode: 404 } };
      return { userId, displayName: 'Mira' };
    });
    const pass = vi.spyOn(MatchingApi, 'pass');
    const { result } = renderHook(() => useCandidates({ lat: 20, lon: 70 }, { enabled: true }));
    await waitFor(() => expect(result.current.candidates.map(c => c.id)).toEqual(['available']));
    expect(discover).toHaveBeenCalledTimes(1);
    expect(discover.mock.invocationCallOrder[0]).toBeLessThan(read.mock.invocationCallOrder[0]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(pass).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  it('treats an entirely unavailable page as empty and preserves retry for outages', async () => {
    vi.spyOn(MatchingApi, 'discover').mockResolvedValue({
      candidates: [{ userId: 'gone', distanceKm: 1, score: 0.8 }], count: 1, algorithm: 'Discover',
    } as Awaited<ReturnType<typeof MatchingApi.discover>>);
    vi.spyOn(ProfileApi, 'getMatching').mockRejectedValueOnce(new ApiError('Gone', 404, 'NOT_FOUND'))
      .mockRejectedValueOnce(new Error('Offline'));
    const { result } = renderHook(() => useCandidates({ lat: 20, lon: 70 }, { enabled: true }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.candidates).toEqual([]);
    expect(result.current.error).toBeNull();
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.candidates).toEqual([]);
  });

  it('any other failure is still shown', async () => {
    vi.spyOn(MatchingApi, 'discover').mockRejectedValue(new ApiError('Server error', 500, 'INTERNAL'));
    const onRefused = vi.fn();
    const { result } = renderHook(() => useCandidates({ lat: 19.07, lon: 72.87 }, { enabled: true, onRefused }));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(onRefused).not.toHaveBeenCalled();
  });
});
