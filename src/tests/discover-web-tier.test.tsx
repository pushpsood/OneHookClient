// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { MatchingApi } from '../api/matching';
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

  it('any other failure is still shown', async () => {
    vi.spyOn(MatchingApi, 'discover').mockRejectedValue(new ApiError('Server error', 500, 'INTERNAL'));
    const onRefused = vi.fn();
    const { result } = renderHook(() => useCandidates({ lat: 19.07, lon: 72.87 }, { enabled: true, onRefused }));
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(onRefused).not.toHaveBeenCalled();
  });
});
