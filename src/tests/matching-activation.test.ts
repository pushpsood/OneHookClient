// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { PreferencesApi } from '../api/preferences';
import { StateApi } from '../api/state';
import { matchingSetupFields } from '../features/profile/matching-setup';
import { useMatchingMode, useMatchingReadiness } from '../features/settings/matching-mode';

const ready = { status: 'READY', generation: 3, discoveryAvailable: true } as const;
const preparing = { ...ready, status: 'PREPARING', discoveryAvailable: false } as const;
const off = { code: 'MATCHING_OFF', $metadata: { httpStatusCode: 403 } };
const active = { userId: 'viewer', matching: { status: 'ON', generation: 3 } };

describe('matching activation', () => {
  it('bundles the initial filters with the draft before enable', () => {
    expect(matchingSetupFields(['FEMALE'])).toEqual({
      interestedIn: ['FEMALE'],
      initialPreferences: { minAge: 18, maxAge: 99, maxDistanceKm: 50 },
    });
    expect(matchingSetupFields(['MALE'], { minAge: 22, maxAge: 33, maxDistanceKm: 9 }))
      .toEqual({ interestedIn: ['MALE'], initialPreferences: { minAge: 22, maxAge: 33, maxDistanceKm: 9 } });
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(StateApi, 'enableMatching').mockResolvedValue(active.matching as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(active as never);
    vi.spyOn(PreferencesApi, 'activation').mockResolvedValue(ready as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('acknowledges State ON without starting readiness checks or repeating the mutation', async () => {
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const first = result.current.enable();
      expect((await result.current.enable()).ok).toBe(false);
      expect((await first).ok).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(changed).toHaveBeenCalledOnce();
    expect(StateApi.enableMatching).toHaveBeenCalledOnce();
    expect(PreferencesApi.activation).not.toHaveBeenCalled();
  });

  const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const open = () => renderHook(() => useMatchingReadiness('viewer', 3, 'DISCOVERY', false));
  it('checks at entry, two and five seconds, then waits for a single explicit retry', async () => {
    const probe = vi.mocked(PreferencesApi.activation).mockResolvedValue(preparing as never);
    const { result } = open();
    await advance(1999);
    expect(probe).toHaveBeenCalledTimes(1);
    await advance(3000);
    expect(probe).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(result.current.status).toBe('PREPARING');
    await advance(25_000);
    expect(probe).toHaveBeenCalledTimes(3);
    act(() => result.current.retry());
    await advance(10_000);
    expect(probe).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe('PREPARING');
    probe.mockResolvedValue(ready as never);
    act(() => result.current.retry());
    await advance();
    expect(result.current.status).toBe('READY');
    expect(StateApi.enableMatching).not.toHaveBeenCalled();
  });

  it('only checks the requested screen and cancels its pending work on exit', async () => {
    const probe = vi.mocked(PreferencesApi.activation).mockResolvedValue(preparing as never);
    const { result, rerender } = renderHook((screen: 'DISCOVERY' | 'LIKES' | undefined) =>
      useMatchingReadiness('viewer', 3, screen, false));
    await advance();
    expect(probe).not.toHaveBeenCalled();
    rerender('DISCOVERY');
    await advance();
    rerender(undefined);
    await advance(10_000);
    expect(probe).toHaveBeenCalledOnce();
    expect(probe.mock.calls[0][0].aborted).toBe(true);
    probe.mockResolvedValue({ ...ready, status: 'PAUSED', discoveryAvailable: false } as never);
    rerender('LIKES');
    await advance();
    expect(result.current.status).toBe('PAUSED');
    expect(result.current.synced).toBe(true);
    rerender('DISCOVERY');
    await advance();
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('rejects stale generations, stale accounts and canceled work', async () => {
    let release!: () => void;
    vi.mocked(PreferencesApi.activation).mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(ready as never);
    }));
    const { result, rerender } = renderHook((id: string) =>
      useMatchingReadiness(id, id === 'viewer' ? 3 : 4, 'DISCOVERY', false), { initialProps: 'viewer' });
    rerender('another');
    release();
    await advance();
    expect(result.current.status).toBe('STALE');
    expect(result.current.synced).toBe(false);
  });

  it.each([{ ...off, code: 'ACCOUNT_SUSPENDED' }, { status: 401 }, { status: 503 }])(
    'does not automatically retry a refusal or outage %j', async (error) => {
      vi.mocked(PreferencesApi.activation).mockRejectedValue(error);
      const { result } = open();
      await advance(25_000);
      expect(result.current.status).toBe('ERROR');
      expect(PreferencesApi.activation).toHaveBeenCalledOnce();
    }
  );

  it('never replays a successful enable after a failed State refresh', async () => {
    const changed = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      expect((await result.current.enable()).ok).toBe(false);
      expect((await result.current.enable()).ok).toBe(true);
    });
    expect(StateApi.enableMatching).toHaveBeenCalledOnce();
  });
});
