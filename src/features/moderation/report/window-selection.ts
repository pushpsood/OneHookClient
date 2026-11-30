/**
 * Evidence window selection (OneHook moderation Phase 2, docs/MODERATION.md §2, §9.3, with message
 * franking: OneHookBackend/docs/message-franking.md §8).
 *
 * Builds the exact set of messages that will be certified for a report: the most recent 200 VERIFIABLE
 * messages within the last 30 days (whichever cap bites first), oldest first. Report evidence is the
 * Chat service's certificates of these messages, so only a message whose franking commitment verified
 * when this device opened it can be included; the others are counted so the preview can say they
 * can't be verified. Each item's `text` is the shared message text `T(m)` the Chat service certifies
 * (OneHookBackend/docs/chat-message-sharing.md, "Report evidence"): photos, videos, voice notes and files
 * by type, name and caption, locations and contacts in full, a live location as its newest certifiable
 * position (the share's latest verified update while it runs, sent as the proof's `liveUpdate`, else the
 * start point: {@link withLiveUpdates}). System
 * and undecryptable messages are skipped; messages from other conversations are never seen here because
 * the caller only ever passes ONE conversation's history.
 *
 * Pure and deterministic so it can be unit-tested without a browser or the network. `nowMs` is
 * injected (defaults to Date.now) so the 30-day cutoff is testable.
 */
import { EVIDENCE_WINDOW } from './evidence-bundle';
import {
  isRenderableFrame,
  liveLocationText,
  messageText,
  readableMessageText,
} from '../../../lib/chat-message-text';
import { liveLocationSessionId, type LiveUpdateLookup } from '../../../lib/live-location-franking';
import { certifiableMessage, type CertifiableMessage } from '../../../lib/message-certify';
import type { FrankingMaterial } from '../../../lib/message-franking';

/** Who sent a message, from the reporter's side (the preview's "You" / "Them"). */
export type SenderSide = 'reporter' | 'reported';

/** A single decrypted source message as the chat UI already holds it (via the E2EE hook). */
export interface SourceMessage {
  messageId: string;
  /** Epoch milliseconds the message was sent (its timestamp, the sort key Chat certifies by). */
  sentAtMs: number;
  senderSide: SenderSide;
  /**
   * The message text `T(m)` (`readableMessageText`), or null for a message that must be skipped: a
   * system message, or anything without readable content.
   */
  text: string | null;
  /** True when the envelope could not be decrypted on this device; such messages are skipped. */
  undecryptable?: boolean;
  /** The exact sealed bytes and franking key, present only when the commitment verified. */
  franking?: FrankingMaterial;
  /** A `live_location` message: the share it starts (its position can move, {@link withLiveUpdates}). */
  liveSessionId?: string;
  /** The share's latest verified update, sent as the proof's `liveUpdate` ({@link withLiveUpdates}). */
  liveUpdate?: FrankingMaterial;
}

/** One message of the evidence window: what the preview shows and what Chat certifies. */
export interface EvidenceWindowItem {
  messageId: string;
  /** ISO-8601 UTC with millisecond precision, for the preview. */
  sentAt: string;
  sentAtMs: number;
  senderSide: SenderSide;
  /** `T(m)`, as Chat certifies it. */
  text: string;
  /** The proof material for `CertifyMessages`. */
  certifiable: CertifiableMessage;
}

/**
 * Maps one decrypted chat message to an evidence source message, with `T(m)` as its text (null when it
 * has no readable content) and its franking material. Used by both the full-window loader and the
 * chat's snapshot fallback, so the two can never disagree. A live location is its start point here;
 * {@link withLiveUpdates} moves it to the share's latest verified update.
 */
export function evidenceSourceMessage(
  message: {
    messageId: string;
    timestamp: number;
    /** The decrypted body (the chat stores the plaintext in `ciphertext`). */
    ciphertext: string;
    undecryptable?: boolean;
    status?: string | null;
    verifiable?: boolean;
    franking?: FrankingMaterial;
  },
  senderIsMe: boolean
): SourceMessage {
  const source: SourceMessage = {
    messageId: message.messageId,
    sentAtMs: Number(message.timestamp),
    senderSide: senderIsMe ? 'reporter' : 'reported',
    text: readableMessageText({ ...message, senderId: senderIsMe ? 'me' : 'peer' }),
    undecryptable: message.undecryptable,
  };
  const liveSessionId = message.undecryptable ? null : liveLocationSessionId(message.ciphertext ?? '');
  if (liveSessionId) source.liveSessionId = liveSessionId;
  const settled = !message.status || !['SENDING', 'FAILED'].includes(String(message.status).toUpperCase());
  if (message.franking && message.verifiable !== false && settled) source.franking = message.franking;
  return source;
}

/**
 * Live locations at the position Chat will certify: for each `live_location` message whose share runs
 * and has a verified update on this device (`lookup`, lib/live-location.ts `certifiedLiveUpdates`), the
 * text becomes `[Live location] <lat>,<lon>` of that update and the update goes with the proof
 * (`liveUpdate`). Every other message, and a share without one, is unchanged (the start point).
 */
export function withLiveUpdates(
  messages: readonly SourceMessage[],
  lookup: LiveUpdateLookup | undefined
): SourceMessage[] {
  if (!lookup) return [...messages];
  return messages.map((m) => {
    if (!m.liveSessionId || m.text === null) return m;
    const update = lookup(m.liveSessionId, m.senderSide === 'reporter');
    if (!update) return m;
    return { ...m, text: liveLocationText(update), liveUpdate: update.franking };
  });
}

export interface WindowOptions {
  maxMessages?: number;
  maxDays?: number;
  nowMs?: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** ISO-8601 UTC with millisecond precision, e.g. "2026-10-26T12:34:56.789Z". */
export function toIsoUtcMillis(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

interface Readable extends SourceMessage {
  text: string;
}

/** Readable messages (rendered as `T(m)`) within the last `maxDays`. */
function readableInWindow(messages: readonly SourceMessage[], opts: WindowOptions): Readable[] {
  const maxDays = opts.maxDays ?? EVIDENCE_WINDOW.maxDays;
  const nowMs = opts.nowMs ?? Date.now();
  const cutoffMs = nowMs - maxDays * MS_PER_DAY;
  return messages
    .map((m) => (typeof m.text === 'string' && isRenderableFrame(m.text) ? { ...m, text: messageText(m.text) } : m))
    .filter(
      (m): m is Readable =>
        !m.undecryptable && typeof m.text === 'string' && !isFramedNonText(m.text) && m.sentAtMs >= cutoffMs
    );
}

function byTime(a: SourceMessage, b: SourceMessage): number {
  if (a.sentAtMs !== b.sentAtMs) return a.sentAtMs - b.sentAtMs;
  if (a.messageId < b.messageId) return -1;
  if (a.messageId > b.messageId) return 1;
  return 0;
}

/**
 * Select the evidence window.
 *
 *  1. Drop undecryptable messages and messages with no text (system), and any message that is not
 *     verifiable (it can never be certified). A framed attachment or structured payload is rendered as
 *     its `T(m)`, never kept as is.
 *  2. Drop anything older than `maxDays` before `nowMs` (30-day cap).
 *  3. Keep only the most recent `maxMessages` (200-message cap).
 *  4. Return them oldest-first (sentAt, then messageId).
 */
export function selectEvidenceWindow(
  messages: readonly SourceMessage[],
  opts: WindowOptions = {}
): EvidenceWindowItem[] {
  const maxMessages = opts.maxMessages ?? EVIDENCE_WINDOW.maxMessages;
  const eligible: EvidenceWindowItem[] = [];
  for (const m of [...readableInWindow(messages, opts)].sort(byTime)) {
    const certifiable = m.franking
      ? certifiableMessage({
          messageId: m.messageId,
          timestamp: m.sentAtMs,
          verifiable: true,
          franking: m.franking,
          ...(m.liveUpdate ? { liveUpdate: m.liveUpdate } : {}),
        })
      : null;
    if (!certifiable) continue;
    eligible.push({
      messageId: m.messageId,
      sentAt: toIsoUtcMillis(m.sentAtMs),
      sentAtMs: m.sentAtMs,
      senderSide: m.senderSide,
      text: m.text,
      certifiable,
    });
  }
  return eligible.length > maxMessages ? eligible.slice(eligible.length - maxMessages) : eligible;
}

/** Readable messages in the window that can't be verified, so are left out (for the preview's note). */
export function unverifiableInWindow(messages: readonly SourceMessage[], opts: WindowOptions = {}): number {
  return readableInWindow(messages, opts).filter((m) => !m.franking).length;
}

/**
 * Defence in depth: chat plaintext uses C0-control framing (U+0001 attachment envelope with the media
 * key, U+0002 call signal with SDP/ICE, U+0003 structured content). The selector renders U+0001 and
 * U+0003 frames as `T(m)` first; anything else framed (a call signal) must never enter an evidence
 * window even if an upstream mapper let it through. Tab, newline and carriage return are ordinary text.
 */
export function isFramedNonText(text: string): boolean {
  if (text.length === 0) return false;
  if (text.includes('\u0001') || text.includes('\u0002')) return true;
  const c = text.charCodeAt(0);
  return c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d;
}
