// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RecommendationOutbox } from '../lib/recommendation-outbox';

vi.mock('../api/external-sdk-clients', () => ({}));
const skip = '7211bf54-70af-4d50-b419-dbee131d37a0.skip';

beforeEach(() => { vi.stubGlobal('localStorage', window.sessionStorage); vi.useFakeTimers(); });
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('recovers a lost acknowledgement after restart only for the original member', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true);
  const first = new RecommendationOutbox(send);
  first.record('one', skip);
  first.record('one', skip);
  await vi.advanceTimersByTimeAsync(0);
  expect(localStorage.length).toBe(1);
  vi.clearAllTimers();
  const fresh = new RecommendationOutbox(send);
  fresh.resume('two');
  fresh.record('two', 'untrusted.skip');
  expect(send).toHaveBeenCalledTimes(1);
  fresh.resume('one');
  await vi.advanceTimersByTimeAsync(0);
  expect(send.mock.calls).toEqual([['one', [skip]], ['one', [skip]]]);
  expect(localStorage.length).toBe(0);
});

it('retries negative acknowledgements and drains only the acknowledged batch', async () => {
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const box = new RecommendationOutbox(send);
  box.record('one', skip);
  for (let i = 0; i < 15; i++) box.record('one', crypto.randomUUID() + '.open');
  await vi.advanceTimersByTimeAsync(999);
  expect(send).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(16);
  await vi.advanceTimersByTimeAsync(1);
  expect(send.mock.calls.map(call => call[1].length)).toEqual([1, 15, 1]);
  expect(localStorage.length).toBe(0);
});

it('expires old events before trying the network on next launch', async () => {
  const send = vi.fn().mockResolvedValue(false);
  new RecommendationOutbox(send).record('one', skip);
  await vi.advanceTimersByTimeAsync(0);
  vi.clearAllTimers();
  vi.setSystemTime(Date.now() + 600000);
  new RecommendationOutbox(send).resume('one');
  expect(send).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
});
