import { describe, expect, it, vi, afterEach } from 'vitest';
import { graphRequest, recover, retryDelay, transfer } from '../lib/request-recovery';

afterEach(() => vi.useRealTimers());
describe('request recovery', () => {
  it('uses one budget across transient failures and link renewal', async () => {
    vi.useFakeTimers();
    const get = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValue(new Response(null, { status: 503 }));
    const renew = vi.fn().mockResolvedValue(true);
    const pending = transfer(get, undefined, renew);
    await vi.runAllTimersAsync();
    expect((await pending).status).toBe(503);
    expect(get).toHaveBeenCalledTimes(3);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('never retries a decoder error or mutation', async () => {
    const decode = vi.fn().mockRejectedValue(new TypeError('Bad media'));
    await expect(recover(decode)).rejects.toThrow('Bad media');
    expect(decode).toHaveBeenCalledTimes(1);
    const post = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(graphRequest('mutation Send', post)).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('honors backoff, rejects long waits and stops on cancellation', async () => {
    expect(retryDelay(0, 429, '3')).toBe(3000);
    expect(retryDelay(0, 429, '6')).toBeNull();
    expect(retryDelay(0, 404)).toBeNull();
    const controller = new AbortController();
    const read = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const pending = recover(read, undefined, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).toHaveBeenCalledTimes(1);
  });
});
