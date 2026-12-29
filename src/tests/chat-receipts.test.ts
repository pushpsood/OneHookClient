import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Delivered / read receipts, end to end on the web client:
 *  - the receipt mutations and the onMessageStatusUpdate subscription select `matchId` (AppSync routes
 *    onMessageStatusUpdate(matchId) by the mutation RESPONSE's matchId: without it no receipt was pushed);
 *  - ReceiptSender sends each receipt once, at once, retries a failure, and never fights a READ;
 *  - applyReceipt moves the sender's bubble in place and never backwards.
 */

const mocks = vi.hoisted(() => ({ graphql: vi.fn() }));
vi.mock('aws-amplify/api', () => ({ generateClient: () => ({ graphql: mocks.graphql }) }));

import { ChatMessagingApi } from '../api/chat';
import { GraphQLOperationError } from '../api/graphql-error';
import { ReceiptSender, advanceStatus, applyReceipt, statusRank, type ReceiptTransport } from '../lib/chat-receipts';

const MATCH = 'match-1';
const ME = 'user-me';

function transport(): ReceiptTransport & { markAsDelivered: ReturnType<typeof vi.fn>; markAsRead: ReturnType<typeof vi.fn> } {
  return {
    markAsDelivered: vi.fn(() => Promise.resolve({})),
    markAsRead: vi.fn(() => Promise.resolve({})),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('receipt selection sets (subscribers get only what the mutation selected)', () => {
  beforeEach(() => mocks.graphql.mockReset());

  it.each([
    ['markAsDelivered', () => ChatMessagingApi.markAsDelivered(MATCH, 42, 'msg-1', ME)],
    ['markAsRead', () => ChatMessagingApi.markAsRead(MATCH, 42, 'msg-1', ME)],
  ])('%s selects matchId, messageId, status and timestamp', async (field, call) => {
    mocks.graphql.mockResolvedValue({ data: { [field]: { matchId: MATCH, messageId: 'msg-1', status: 'READ', timestamp: 42 } } });
    await call();
    const { query, variables } = mocks.graphql.mock.calls[0][0];
    const selection = query.slice(query.indexOf(`${field}(`));
    for (const f of ['matchId', 'messageId', 'status', 'timestamp']) expect(selection).toMatch(new RegExp(`\\b${f}\\b`));
    expect(selection).toMatch(/\{\s*wake\s+matchId\s+messageId\s+status\s+timestamp\s*\}/);
    expect(variables).toEqual({ matchId: MATCH, timestamp: 42, messageId: 'msg-1', userId: ME });
  });

  it('onMessageStatusUpdate fetches the receipt under the current sign-in', async () => {
    const next: Array<(v: unknown) => void> = [];
    mocks.graphql.mockReturnValue({ subscribe: (o: { next: (v: unknown) => void }) => (next.push(o.next), { unsubscribe: vi.fn() }) });
    const onUpdate = vi.fn();
    ChatMessagingApi.subscribeToStatusUpdates(MATCH, onUpdate);
    const { query, variables } = mocks.graphql.mock.calls[0][0];
    expect(variables).toEqual({ matchId: MATCH });
    expect(query).toMatch(/onMessageStatusUpdate\(matchId: \$matchId\)\s*\{\s*wake\s*\}/);
    mocks.graphql.mockResolvedValue({ data: { openMatchDelivery: JSON.stringify({
      matchId: MATCH, messageId: 'msg-1', status: 'READ', timestamp: 42
    }) } });
    next[0]({ data: { onMessageStatusUpdate: { wake: 'opaque' } } });
    await flush();
    expect(mocks.graphql.mock.calls[1][0].variables).toEqual({ matchId: MATCH, kind: 'MessageReceipt', wake: 'opaque' });
    expect(onUpdate).toHaveBeenCalledWith({ matchId: MATCH, messageId: 'msg-1', status: 'READ', timestamp: 42 });
  });
});

describe('ReceiptSender (recipient side)', () => {
  it('a received partner message is marked delivered immediately, exactly once', () => {
    const t = transport();
    const sender = new ReceiptSender(t);
    const msg = { messageId: 'msg-1', timestamp: 42, status: 'SENT' };
    expect(sender.delivered(MATCH, msg, ME)).toBe(true);
    expect(t.markAsDelivered).toHaveBeenCalledTimes(1);
    expect(t.markAsDelivered).toHaveBeenCalledWith(MATCH, 42, 'msg-1', ME);
    // The fetch, the live event and the app-wide watcher all see it: still one receipt.
    expect(sender.delivered(MATCH, msg, ME)).toBe(false);
    expect(t.markAsDelivered).toHaveBeenCalledTimes(1);
  });

  it('on screen: markAsRead goes at once, even while delivered is in flight; delivered is never sent after read', () => {
    const t = transport();
    t.markAsDelivered.mockReturnValue(new Promise(() => undefined));
    const sender = new ReceiptSender(t);
    const msg = { messageId: 'msg-1', timestamp: 42, status: 'SENT' };
    sender.delivered(MATCH, msg, ME);
    expect(sender.read(MATCH, msg, ME)).toBe(true);
    expect(t.markAsRead).toHaveBeenCalledWith(MATCH, 42, 'msg-1', ME);
    expect(sender.read(MATCH, msg, ME)).toBe(false);
    const other = { messageId: 'msg-2', timestamp: 43, status: 'SENT' };
    sender.read(MATCH, other, ME);
    expect(sender.delivered(MATCH, other, ME)).toBe(false);
    expect(t.markAsDelivered).toHaveBeenCalledTimes(1);
  });

  it('skips what the server status already covers, and needs a signed-in user', () => {
    const t = transport();
    const sender = new ReceiptSender(t);
    expect(sender.delivered(MATCH, { messageId: 'a', timestamp: 1, status: 'DELIVERED' }, ME)).toBe(false);
    expect(sender.read(MATCH, { messageId: 'b', timestamp: 2, status: 'READ' }, ME)).toBe(false);
    expect(sender.read(MATCH, { messageId: 'c', timestamp: 3, status: 'DELIVERED' }, ME)).toBe(true);
    expect(sender.delivered(MATCH, { messageId: 'd', timestamp: 4, status: 'SENT' }, undefined)).toBe(false);
    expect(t.markAsDelivered).not.toHaveBeenCalled();
    expect(t.markAsRead).toHaveBeenCalledTimes(1);
  });

  it('retries a failed receipt, then succeeds', async () => {
    const t = transport();
    t.markAsDelivered.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({});
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    const sender = new ReceiptSender(t, [1000, 4000], (fn, ms) => {
      scheduled.push({ fn, ms });
      return 0 as unknown as ReturnType<typeof setTimeout>;
    });
    sender.delivered(MATCH, { messageId: 'msg-1', timestamp: 42, status: 'SENT' }, ME);
    await flush();
    expect(scheduled.map((s) => s.ms)).toEqual([1000]);
    scheduled[0].fn();
    await flush();
    expect(t.markAsDelivered).toHaveBeenCalledTimes(2);
    expect(scheduled).toHaveLength(1);
  });

  it('ConditionalCheckFailed on delivered means "already read": no retry, no resend', async () => {
    const t = transport();
    t.markAsDelivered.mockRejectedValue(
      new GraphQLOperationError('The conditional request failed', 'DynamoDB:ConditionalCheckFailedException')
    );
    const schedule = vi.fn();
    const sender = new ReceiptSender(t, [1000], schedule);
    const msg = { messageId: 'msg-1', timestamp: 42, status: 'SENT' };
    sender.delivered(MATCH, msg, ME);
    await flush();
    expect(schedule).not.toHaveBeenCalled();
    expect(sender.delivered(MATCH, msg, ME)).toBe(false);
  });

  it('after the last retry fails, a later sighting may send it again', async () => {
    const t = transport();
    t.markAsRead.mockRejectedValue(new Error('offline'));
    const sender = new ReceiptSender(t, []);
    const msg = { messageId: 'msg-1', timestamp: 42, status: 'DELIVERED' };
    sender.read(MATCH, msg, ME);
    await flush();
    expect(sender.read(MATCH, msg, ME)).toBe(true);
  });
});

describe('applyReceipt (sender side, live)', () => {
  const bubbles = () => [
    { messageId: 'msg-1', status: 'SENT', senderId: 'me' },
    { messageId: 'msg-2', status: 'SENT', senderId: 'me' },
  ];

  it('moves the one bubble in place: SENT → DELIVERED → READ', () => {
    const delivered = applyReceipt(bubbles(), { matchId: MATCH, messageId: 'msg-1', status: 'DELIVERED' }, 1000);
    expect(delivered[0]).toMatchObject({ status: 'DELIVERED', deliveredAt: 1000 });
    expect(delivered[1].status).toBe('SENT');
    const read = applyReceipt(delivered, { matchId: MATCH, messageId: 'msg-1', status: 'READ' }, 2000);
    expect(read[0]).toMatchObject({ status: 'READ', deliveredAt: 1000, readAt: 2000 });
  });

  it('never moves backwards, and returns the same array when nothing changes', () => {
    const read = applyReceipt(bubbles(), { messageId: 'msg-1', status: 'READ' }, 1000);
    expect(read[0]).toMatchObject({ status: 'READ', deliveredAt: 1000, readAt: 1000 });
    expect(applyReceipt(read, { messageId: 'msg-1', status: 'DELIVERED' })).toBe(read);
    expect(applyReceipt(read, { messageId: 'unknown', status: 'READ' })).toBe(read);
  });

  it('status ranks', () => {
    expect(statusRank('SENT')).toBeLessThan(statusRank('DELIVERED'));
    expect(statusRank('DELIVERED')).toBeLessThan(statusRank('READ'));
    expect(advanceStatus('READ', 'DELIVERED')).toBe('READ');
    expect(advanceStatus('SENT', 'DELIVERED')).toBe('DELIVERED');
  });
});
