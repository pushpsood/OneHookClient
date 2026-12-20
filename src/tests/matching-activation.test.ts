// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { PreferencesApi } from '../api/preferences';
import { StateApi } from '../api/state';
import { useMatchingMode, useMatchingReadiness, waitForMatching } from '../features/settings/matching-mode';

const ready = { status: 'READY', generation: 3, discoveryAvailable: true } as const;
const preparing = { ...ready, status: 'PREPARING', discoveryAvailable: false } as const;
const off = { code: 'MATCHING_OFF', $metadata: { httpStatusCode: 403 } };
const active = { userId: 'viewer', matching: { status: 'ON', generation: 3 } };

describe('matching activation', () => {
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

  it('waits for membership before announcing success and only sends one activation', async () => {
    vi.mocked(PreferencesApi.activation).mockResolvedValueOnce(preparing as never).mockResolvedValueOnce(preparing as never);
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      expect((await result.current.enable()).ok).toBe(false);
      await vi.advanceTimersByTimeAsync(249);
      expect(changed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect((await activation).ok).toBe(true);
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
    expect(PreferencesApi.activation).toHaveBeenCalledTimes(3);
    expect(result.current.busy).toBe(false);
  });

  it.each([{ ...off, code: 'ACCOUNT_SUSPENDED' }, { ...off, status: 401 }, { status: 503 }])(
    'does not retry another refusal or outage %j', async (error) => {
      vi.mocked(PreferencesApi.activation).mockRejectedValue(error);
      await expect(waitForMatching('viewer', 3, new AbortController().signal)).rejects.toEqual(error);
      expect(PreferencesApi.activation).toHaveBeenCalledTimes(1);
      expect(StateApi.getUserState).not.toHaveBeenCalled();
    }
  );

  it.each([
    { ...active, userId: 'other' },
    { ...active, matching: { status: 'ERASING', generation: 3 } },
    { ...active, matching: { status: 'ON', generation: 4 } },
  ])('rejects a superseded activation %j', async (state) => {
    vi.mocked(StateApi.getUserState).mockResolvedValue(state as never);
    expect(await waitForMatching('viewer', 3, new AbortController().signal)).toBe(false);
  });

  it('checks within 450 ms after a seven-second first activation without overlapping reads', async () => {
    const start = Date.now();
    let inFlight = 0;
    vi.mocked(PreferencesApi.activation).mockImplementation(async () => {
      expect(++inFlight).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 40));
      inFlight--;
      return (Date.now() - start < 7_000 ? preparing : ready) as never;
    });
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(7_000);
      expect(changed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(450 + 40);
      expect(changed).toHaveBeenCalledTimes(1);
      expect((await activation).ok).toBe(true);
    });
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
  });

  it('allows a slow projection to finish without another enable', async () => {
    const start = Date.now();
    vi.mocked(PreferencesApi.activation).mockImplementation(async () => {
      if (Date.now() - start < 18_000) return preparing as never;
      return ready as never;
    });
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(18_000);
      expect(changed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(4_000);
      expect((await activation).ok).toBe(true);
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
  });

  it('stops after bounded retries without promising access', async () => {
    vi.mocked(PreferencesApi.activation).mockResolvedValue(preparing as never);
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(26_000);
      expect(await activation).toMatchObject({ ok: false, message: expect.stringContaining('syncing') });
    });
    expect(PreferencesApi.activation).toHaveBeenCalledTimes(31);
    expect(changed).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
  });

  it('reports a failed confirmation without retrying the activation', async () => {
    vi.mocked(PreferencesApi.activation).mockRejectedValue({ status: 401 });
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      expect(await result.current.enable()).toMatchObject({ ok: false, message: expect.stringContaining('Refresh') });
    });
    expect(PreferencesApi.activation).toHaveBeenCalledTimes(1);
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('cancels an in-flight confirmation on an account switch', async () => {
    vi.mocked(PreferencesApi.activation).mockImplementation((signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const changed = vi.fn();
    const { result, rerender } = renderHook((id: string) => useMatchingMode(id, changed), { initialProps: 'viewer' });
    const activation = result.current.enable();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    rerender('other');
    await act(async () => { expect((await activation).ok).toBe(false); });
    expect(changed).not.toHaveBeenCalled();
    expect(StateApi.getUserState).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
  });

  it('stops probing if the initiating screen goes away', async () => {
    vi.mocked(PreferencesApi.activation).mockResolvedValue(preparing as never);
    const changed = vi.fn();
    const { result, unmount } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(1);
      unmount();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await activation).ok).toBe(false);
    });
    expect(PreferencesApi.activation).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('only permits legacy polling for the old gateway missing-route response', async () => {
    vi.mocked(PreferencesApi.activation).mockRejectedValue({ status: 403, code: 'MISSING_AUTHENTICATION_TOKEN', error: 'Missing Authentication Token' });
    const legacy = vi.spyOn(PreferencesApi, 'get').mockRejectedValueOnce(off).mockResolvedValue({} as never);
    const check = waitForMatching('viewer', 3, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(101);
    expect(await check).toBe(true);
    expect(legacy).toHaveBeenCalledTimes(2);
  });

  it.each([{ ...ready, generation: 2 }, { ...ready, status: 'ERASING' }, { ...ready, status: 'OFF' },
    { ...ready, discoveryAvailable: false }, { ...ready, status: 'PAUSED' }])(
    'never admits an inconsistent or obsolete observation %j', async (status) => {
      vi.mocked(PreferencesApi.activation).mockResolvedValue(status as never);
      expect(await waitForMatching('viewer', 3, new AbortController().signal)).toBe(false);
      expect(StateApi.getUserState).not.toHaveBeenCalled();
    });

  it('rechecks readiness on refresh, capacity changes and a new generation without enabling', async () => {
    vi.mocked(PreferencesApi.activation).mockResolvedValueOnce(preparing as never)
      .mockResolvedValueOnce({ ...preparing, status: 'PAUSED' } as never);
    const { result, rerender } = renderHook(({ gen, paused }) => useMatchingReadiness('viewer', gen, paused),
      { initialProps: { gen: 3, paused: true } });
    expect(result.current.synced).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(result.current.status).toBe('PAUSED');
    rerender({ gen: 3, paused: false });
    expect(result.current.synced).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.status).toBe('READY');
    rerender({ gen: 4, paused: false });
    expect(result.current.synced).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.status).toBe('STALE');
    expect(StateApi.enableMatching).not.toHaveBeenCalled();
  });

  it('rejects a late READY when another generation replaces the accepted activation', async () => {
    vi.mocked(PreferencesApi.activation).mockResolvedValueOnce({ ...ready, generation: 4 } as never);
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      expect(await result.current.enable()).toMatchObject({ ok: false, message: expect.stringContaining('changed') });
    });
    expect(changed).not.toHaveBeenCalled();
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
  });

  it('retries confirmation without repeating a successful State mutation', async () => {
    vi.mocked(PreferencesApi.activation).mockRejectedValueOnce({ status: 503 });
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      expect((await result.current.enable()).ok).toBe(false);
      expect((await result.current.enable()).ok).toBe(true);
    });
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});
