/**
 * Delivered / read receipts (OneHookBackend packages/chat/README.md "Receipts, client contract").
 *
 * Recipient side: `ReceiptSender` sends `markAsDelivered` as soon as this device holds a partner message
 * (live or from a read, on any screen) and `markAsRead` as soon as the open, visible conversation shows
 * it. It sends each receipt once per message, retries a failed one a few times, and treats
 * `ConditionalCheckFailed` on delivered as "already read" (the server never moves a status back).
 *
 * Sender side: `applyReceipt` moves one bubble's ticks in place from an `onMessageStatusUpdate` event,
 * never backwards (events can arrive out of order).
 */
import type { MessageStatus } from '../types';

const RANK: Record<string, number> = { SENDING: 0, FAILED: 0, SENT: 1, DELIVERED: 2, READ: 3 };

/** How far along a status is (SENT < DELIVERED < READ). Unknown values rank lowest. */
export function statusRank(status: string | null | undefined): number {
  return (status && RANK[status]) || 0;
}

/** The later of two statuses: a receipt never moves a message backwards. */
export function advanceStatus<S extends string>(current: S, incoming: S): S {
  return statusRank(incoming) > statusRank(current) ? incoming : current;
}

export interface ReceiptEvent {
  messageId: string;
  status: MessageStatus | string;
  matchId?: string | null;
}

interface ReceiptTarget {
  messageId: string;
  status: MessageStatus | string;
  deliveredAt?: number;
  readAt?: number;
}

/**
 * Applies one receipt to the list, in place by `messageId`. Returns the SAME array when nothing changes
 * (a duplicate or an older status), so React skips the render.
 */
export function applyReceipt<T extends ReceiptTarget>(messages: T[], receipt: ReceiptEvent, now: number = Date.now()): T[] {
  let changed = false;
  const next = messages.map((m) => {
    if (m.messageId !== receipt.messageId) return m;
    if (statusRank(receipt.status) <= statusRank(m.status)) return m;
    changed = true;
    const status = receipt.status as T['status'];
    if (statusRank(receipt.status) >= RANK.READ) {
      return { ...m, status, deliveredAt: m.deliveredAt ?? now, readAt: m.readAt ?? now };
    }
    return { ...m, status, deliveredAt: m.deliveredAt ?? now };
  });
  return changed ? next : messages;
}

export type ReceiptKind = 'DELIVERED' | 'READ';

export interface ReceiptTransport {
  markAsDelivered(matchId: string, timestamp: number, messageId: string, userId: string): Promise<unknown>;
  markAsRead(matchId: string, timestamp: number, messageId: string, userId: string): Promise<unknown>;
}

export interface ReceiptMessage {
  messageId: string;
  timestamp: number;
  /** The server's status of the message. A partner message already at the receipt's status is skipped. */
  status?: string | null;
}

/** Delays before each retry of a failed receipt. */
export const RECEIPT_RETRY_DELAYS_MS = [1_000, 4_000, 15_000];

function errorTypeOf(err: unknown): string {
  const type = (err as { errorType?: unknown } | null)?.errorType;
  return typeof type === 'string' ? type : '';
}

/**
 * Sends each receipt once, as soon as asked. A receipt already sent (or in flight) for a message, or one
 * the message's server status already covers, is not sent again; a READ covers DELIVERED.
 */
export class ReceiptSender {
  /** messageId → the highest receipt sent or in flight. */
  private readonly sent = new Map<string, number>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly transport: ReceiptTransport,
    private readonly retryDelaysMs: readonly number[] = RECEIPT_RETRY_DELAYS_MS,
    private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout
  ) {}

  /** This device holds the partner's message: tell the sender it was delivered. */
  delivered(matchId: string, message: ReceiptMessage, userId: string | undefined): boolean {
    return this.send('DELIVERED', matchId, message, userId);
  }

  /** The partner's message is on screen in the open, visible conversation: tell the sender it was read. */
  read(matchId: string, message: ReceiptMessage, userId: string | undefined): boolean {
    return this.send('READ', matchId, message, userId);
  }

  /** Forgets everything (sign-out). */
  reset(): void {
    this.sent.clear();
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  private send(kind: ReceiptKind, matchId: string, message: ReceiptMessage, userId: string | undefined): boolean {
    if (!matchId || !userId || !message.messageId) return false;
    const rank = RANK[kind];
    if (statusRank(message.status) >= rank) return false;
    if ((this.sent.get(message.messageId) ?? 0) >= rank) return false;
    this.sent.set(message.messageId, rank);
    this.attempt(kind, matchId, message, userId, 0);
    return true;
  }

  private attempt(kind: ReceiptKind, matchId: string, message: ReceiptMessage, userId: string, tries: number): void {
    const call =
      kind === 'READ'
        ? this.transport.markAsRead(matchId, message.timestamp, message.messageId, userId)
        : this.transport.markAsDelivered(matchId, message.timestamp, message.messageId, userId);
    call.catch((err: unknown) => {
      const type = errorTypeOf(err);
      // Delivered after read: the server refused to move READ back. Nothing to do.
      if (type.includes('ConditionalCheckFailed')) return;
      // A READ sent meanwhile covers this DELIVERED.
      if ((this.sent.get(message.messageId) ?? 0) > RANK[kind]) return;
      if (type === 'Unauthorized' || tries >= this.retryDelaysMs.length) {
        // Gave up: a later sighting (the next read or event) may try again.
        if (this.sent.get(message.messageId) === RANK[kind]) this.sent.delete(message.messageId);
        return;
      }
      const timer = this.schedule(() => {
        this.timers.delete(timer);
        this.attempt(kind, matchId, message, userId, tries + 1);
      }, this.retryDelaysMs[tries]);
      this.timers.add(timer);
    });
  }
}
