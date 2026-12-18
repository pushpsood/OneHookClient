// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { PreferencesApi } from '../api/preferences';
import { StateApi } from '../api/state';
import { useMatchingMode, waitForMatching } from '../features/settings/matching-mode';

const off = { code: 'MATCHING_OFF', $metadata: { httpStatusCode: 403 } };
const active = { userId: 'viewer', matching: { status: 'ON', generation: 3 } };

describe('matching activation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(StateApi, 'enableMatching').mockResolvedValue(active.matching as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(active as never);
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({} as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('waits for membership before announcing success and only sends one activation', async () => {
    vi.mocked(PreferencesApi.get).mockRejectedValueOnce(off).mockRejectedValueOnce(off);
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      expect((await result.current.enable()).ok).toBe(false);
      await vi.advanceTimersByTimeAsync(449);
      expect(changed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect((await activation).ok).toBe(true);
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
    expect(PreferencesApi.get).toHaveBeenCalledTimes(3);
    expect(result.current.busy).toBe(false);
  });

  it.each([{ ...off, code: 'ACCOUNT_SUSPENDED' }, { ...off, status: 401 }, { status: 503 }])(
    'does not retry another refusal or outage %j', async (error) => {
      vi.mocked(PreferencesApi.get).mockRejectedValue(error);
      await expect(waitForMatching('viewer', 3, new AbortController().signal)).rejects.toEqual(error);
      expect(PreferencesApi.get).toHaveBeenCalledTimes(1);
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

  it('allows a slow projection to finish without another enable', async () => {
    const start = Date.now();
    vi.mocked(PreferencesApi.get).mockImplementation(async () => {
      if (Date.now() - start < 18_000) throw off;
      return {} as never;
    });
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(18_000);
      expect(changed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await activation).ok).toBe(true);
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
  });

  it('stops after bounded retries without promising access', async () => {
    vi.mocked(PreferencesApi.get).mockRejectedValue(off);
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(26_000);
      expect(await activation).toMatchObject({ ok: false, message: expect.stringContaining('syncing') });
    });
    expect(PreferencesApi.get).toHaveBeenCalledTimes(11);
    expect(changed).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
  });

  it('reports a failed confirmation without retrying the activation', async () => {
    vi.mocked(PreferencesApi.get).mockRejectedValue({ status: 401 });
    const changed = vi.fn();
    const { result } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      expect(await result.current.enable()).toMatchObject({ ok: false, message: expect.stringContaining('Refresh') });
    });
    expect(PreferencesApi.get).toHaveBeenCalledTimes(1);
    expect(StateApi.enableMatching).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('cancels an in-flight confirmation on an account switch', async () => {
    vi.mocked(PreferencesApi.get).mockImplementation((_id, signal) => new Promise((_resolve, reject) => {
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
    vi.mocked(PreferencesApi.get).mockRejectedValue(off);
    const changed = vi.fn();
    const { result, unmount } = renderHook(() => useMatchingMode('viewer', changed));
    await act(async () => {
      const activation = result.current.enable();
      await vi.advanceTimersByTimeAsync(1);
      unmount();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await activation).ok).toBe(false);
    });
    expect(PreferencesApi.get).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });
});
