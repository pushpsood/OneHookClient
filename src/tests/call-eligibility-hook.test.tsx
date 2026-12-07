// @vitest-environment jsdom
/**
 * useCallEligibility (round 4, §6): the call buttons stay LOCKED until each person has sent a
 * message, and unlock INSTANTLY once the conversation shows a message from each side that reached
 * the server: in the same render, without waiting for a (throttled) server check, and a late
 * "locked" answer from an older check never relocks them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { CallEligibility } from '../api/calls';

const api = vi.hoisted(() => ({ getCallEligibility: vi.fn<(matchId: string) => Promise<CallEligibility | null>>() }));
vi.mock('../api/calls', () => ({ CallApi: api }));

import { useCallEligibility } from '../hooks/use-calls';
import { bothHaveMessaged } from '../lib/call-eligibility';

const LOCKED: CallEligibility = { allowed: false, reason: 'MESSAGE_FIRST', message: 'Calling unlocks once you have both sent a message' };
const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

afterEach(() => {
  cleanup();
  api.getCallEligibility.mockReset();
});

describe('useCallEligibility', () => {
  it('shows the lock while the server says MESSAGE_FIRST and only one side has messaged', async () => {
    api.getCallEligibility.mockResolvedValue(LOCKED);
    const messages = [{ senderId: 'peer-1', status: 'SENT' }];
    const { result } = renderHook(() => useCallEligibility('m1', true, bothHaveMessaged(messages)));
    await flush();
    expect(result.current.locked).toBe(true);
    expect(result.current.lockMessage).toBe(LOCKED.message);
  });

  it('unlocks in the same render once my sent message joins theirs; a later locked answer never relocks', async () => {
    let resolveSlow: (v: CallEligibility) => void = () => undefined;
    api.getCallEligibility
      .mockResolvedValueOnce(LOCKED)
      .mockImplementationOnce(() => new Promise<CallEligibility>((r) => (resolveSlow = r)));
    let messages: Array<{ senderId: string; status: string }> = [{ senderId: 'peer-1', status: 'SENT' }];
    const { result, rerender } = renderHook(() => useCallEligibility('m1', true, bothHaveMessaged(messages)));
    await flush();
    expect(result.current.locked).toBe(true);

    // My message is still sending: still locked. A re-check goes out (it will answer "locked" late).
    messages = [...messages, { senderId: 'me', status: 'SENDING' }];
    rerender();
    expect(result.current.locked).toBe(true);
    act(() => result.current.recheck());

    // The server accepted it: unlocked at once, no answer awaited.
    messages = messages.map((m) => (m.senderId === 'me' ? { ...m, status: 'SENT' } : m));
    rerender();
    expect(result.current.locked).toBe(false);

    resolveSlow(LOCKED);
    await flush();
    expect(result.current.locked).toBe(false);
  });

  it('a failed send keeps the lock', async () => {
    api.getCallEligibility.mockResolvedValue(LOCKED);
    const messages = [
      { senderId: 'peer-1', status: 'SENT' },
      { senderId: 'me', status: 'FAILED' },
    ];
    const { result } = renderHook(() => useCallEligibility('m1', true, bothHaveMessaged(messages)));
    await flush();
    expect(result.current.locked).toBe(true);
  });

  it('a conversation opened after both have messaged is unlocked from the first render', async () => {
    api.getCallEligibility.mockResolvedValue(LOCKED); // a stale server answer
    const messages = [
      { senderId: 'me', status: 'READ' },
      { senderId: 'peer-1', status: 'SENT' },
    ];
    const { result } = renderHook(() => useCallEligibility('m1', true, bothHaveMessaged(messages)));
    expect(result.current.locked).toBe(false);
    await flush();
    expect(result.current.locked).toBe(false);
  });

  it('makes no request and stays unlocked for a surface without a real peer', async () => {
    const { result } = renderHook(() => useCallEligibility('m1', false, false));
    await flush();
    expect(result.current.locked).toBe(false);
    expect(api.getCallEligibility).not.toHaveBeenCalled();
  });
});
