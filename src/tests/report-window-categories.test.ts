/**
 * Evidence window selection + category rules (OneHook moderation Phase 2, with message franking: only
 * verifiable messages can be certified, so only they are in the window).
 */
import { describe, it, expect } from 'vitest';
import {
  evidenceSourceMessage,
  selectEvidenceWindow,
  toIsoUtcMillis,
  unverifiableInWindow,
  type SourceMessage,
} from '../features/moderation/report/window-selection';
import { fakeFranking } from './support/franking';
import { frameAttachment } from '../lib/chat-attachments';
import { frameStructuredContent } from '../lib/chat-structured';
import {
  REPORT_CATEGORIES,
  getCategoryMeta,
  ReportCategory,
  NOT_REPORTABLE_CASES,
  DETAILS_MAX_CHARS,
} from '../features/moderation/report/categories';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-10-26T12:00:00.000Z');

function msg(id: string, offsetMs: number, side: 'reporter' | 'reported', text: string | null): SourceMessage {
  return { messageId: id, sentAtMs: NOW + offsetMs, senderSide: side, text, franking: fakeFranking(text ?? '') };
}

/** What the preview shows of each window item (the proof material is checked separately). */
const shown = (items: ReturnType<typeof selectEvidenceWindow>) =>
  items.map(({ messageId, sentAt, senderSide, text }) => ({ messageId, sentAt, senderSide, text }));

describe('selectEvidenceWindow', () => {
  it('sorts oldest-first by sentAt then messageId and maps to ISO-8601 UTC ms', () => {
    const out = selectEvidenceWindow(
      [
        msg('b', -1000, 'reported', 'second'),
        msg('a', -2000, 'reporter', 'first'),
      ],
      { nowMs: NOW }
    );
    expect(out.map((m) => m.messageId)).toEqual(['a', 'b']);
    expect(shown(out)[0]).toEqual({
      messageId: 'a',
      sentAt: toIsoUtcMillis(NOW - 2000),
      senderSide: 'reporter',
      text: 'first',
    });
    // What Chat certifies: the message's sort key and its franking material.
    expect(out[0].certifiable).toEqual({ messageId: 'a', timestamp: NOW - 2000, franking: fakeFranking('first') });
    // ISO format has millisecond precision and a Z suffix
    expect(out[0].sentAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('breaks sentAt ties by messageId (lexicographic)', () => {
    const out = selectEvidenceWindow(
      [msg('b', 0, 'reported', 'two'), msg('a', 0, 'reporter', 'one')],
      { nowMs: NOW }
    );
    expect(out.map((m) => m.messageId)).toEqual(['a', 'b']);
  });

  it('skips messages that cannot be verified (no franking material), and counts them for the preview', () => {
    const unverified: SourceMessage = { messageId: 'old', sentAtMs: NOW - 2000, senderSide: 'reported', text: 'before franking' };
    const out = selectEvidenceWindow([unverified, msg('ok', -1000, 'reporter', 'keep me')], { nowMs: NOW });
    expect(out.map((m) => m.messageId)).toEqual(['ok']);
    expect(unverifiableInWindow([unverified, msg('ok', -1000, 'reporter', 'keep me')], { nowMs: NOW })).toBe(1);
  });

  it('skips undecryptable and system (null text) messages', () => {
    const out = selectEvidenceWindow(
      [
        msg('ok', -1000, 'reporter', 'keep me'),
        { ...msg('undec', -900, 'reported', 'x'), undecryptable: true },
        msg('system', -800, 'reported', null),
      ],
      { nowMs: NOW }
    );
    expect(out.map((m) => m.messageId)).toEqual(['ok']);
  });

  it('renders framed attachments and structured content as T(m), never the payload; skips call signals', () => {
    const out = selectEvidenceWindow(
      [
        msg('ok', -1000, 'reporter', 'line one\nline two \u{1F600}'),
        msg('att', -900, 'reported', '\u0001{"contentKey":"SECRET"}'),
        msg('call', -800, 'reported', '\u0002{"sdp":"v=0"}'),
        msg('ctl', -700, 'reported', '\u0003other'),
        msg('photo', -600, 'reported', '\u0001{"v":1,"kind":"image","contentKey":"SECRET","caption":"look"}'),
        msg('place', -500, 'reporter', '\u0003{"v":1,"type":"location","lat":12.9716,"lon":77.5946,"name":"Cafe Mocha"}'),
        msg('ctrl', -400, 'reported', '\u0004binary'),
      ],
      { nowMs: NOW }
    );
    expect(out.map((m) => [m.messageId, m.text])).toEqual([
      ['ok', 'line one\nline two \u{1F600}'],
      ['att', '[Attachment]'],
      ['ctl', '[Unsupported message]'],
      ['photo', '[Photo] look'],
      ['place', '[Location] Cafe Mocha · 12.9716,77.5946'],
    ]);
    expect(JSON.stringify(out)).not.toContain('SECRET');
  });

  it('includes every readable kind with its T(m) text (as the chat maps it)', () => {
    const out = selectEvidenceWindow(
      [
        msg('photo', -900, 'reported', '[Photo] Sunset from the terrace'),
        msg('voice', -800, 'reporter', '[Voice note]'),
        msg('file', -700, 'reported', '[File: Itinerary.pdf] Our plan for Sunday'),
        msg('live', -600, 'reported', '[Live location] 12.971812,77.594901'),
        msg('card', -500, 'reporter', '[Contact] Asha Rao · Acme Studio · +91 98765 43210 · asha@example.com'),
      ],
      { nowMs: NOW }
    );
    expect(out.map((m) => m.messageId)).toEqual(['photo', 'voice', 'file', 'live', 'card']);
    for (const m of shown(out)) expect(Object.keys(m)).toEqual(['messageId', 'sentAt', 'senderSide', 'text']);
  });

  it('evidenceSourceMessage (loader and fallback): T(m) as Chat certifies it (live location = start point), with franking', () => {
    const at = NOW - 1000;
    const m = (messageId: string, ciphertext: string, over: Record<string, unknown> = {}) => ({
      messageId,
      timestamp: at,
      ciphertext,
      status: 'READ',
      verifiable: true,
      franking: fakeFranking(ciphertext),
      ...over,
    });
    const photo = frameAttachment({
      v: 1, kind: 'image', objectKey: 'm/o', contentKey: 'SECRETKEY', nonce: 'bm9uY2U=', mime: 'image/jpeg', name: 'a.jpg', size: 1, caption: 'look',
    });
    const live = frameStructuredContent({
      v: 1, type: 'live_location', sessionId: 'abcdefgh-1234', startedAt: at, expiresAt: at + 60_000, lat: 1, lon: 2,
    });
    const contact = frameStructuredContent({ v: 1, type: 'contact', displayName: 'Asha Rao', phones: [{ value: '+91 1' }] });
    const rows = [
      evidenceSourceMessage(m('t', 'hello'), true),
      evidenceSourceMessage(m('p', photo), false),
      evidenceSourceMessage(m('l', live), false),
      evidenceSourceMessage(m('c', contact), true),
      evidenceSourceMessage(m('x', '', { undecryptable: true }), false),
      evidenceSourceMessage(m('f', 'unsent', { status: 'FAILED' }), true),
      evidenceSourceMessage(m('u', 'not verifiable', { verifiable: false }), false),
    ];
    expect(rows.map((r) => [r.messageId, r.senderSide, r.text])).toEqual([
      ['t', 'reporter', 'hello'],
      ['p', 'reported', '[Photo] look'],
      ['l', 'reported', '[Live location] 1,2'],
      ['c', 'reporter', '[Contact] Asha Rao · +91 1'],
      ['x', 'reported', null],
      ['f', 'reporter', null],
      ['u', 'reported', 'not verifiable'],
    ]);
    expect(rows.find((r) => r.messageId === 'u')?.franking).toBeUndefined();
    expect(rows.find((r) => r.messageId === 'f')?.franking).toBeUndefined();
    const out = selectEvidenceWindow(rows, { nowMs: NOW });
    expect(out.map((r) => r.messageId)).toEqual(['c', 'l', 'p', 't']);
    expect(JSON.stringify(out)).not.toContain('SECRETKEY');
  });

  it('applies the 30-day cap', () => {
    const out = selectEvidenceWindow(
      [
        msg('old', -31 * DAY, 'reported', 'too old'),
        msg('edge', -29 * DAY, 'reporter', 'inside'),
        msg('fresh', -1000, 'reported', 'inside'),
      ],
      { nowMs: NOW, maxDays: 30 }
    );
    expect(out.map((m) => m.messageId)).toEqual(['edge', 'fresh']);
  });

  it('keeps only the most recent 200 messages', () => {
    const many: SourceMessage[] = [];
    for (let i = 0; i < 250; i++) many.push(msg(`m${String(i).padStart(3, '0')}`, -(250 - i) * 1000, 'reporter', `t${i}`));
    const out = selectEvidenceWindow(many, { nowMs: NOW });
    expect(out).toHaveLength(200);
    // The oldest 50 (m000..m049) are dropped; m050 is the first kept.
    expect(out[0].messageId).toBe('m050');
    expect(out[out.length - 1].messageId).toBe('m249');
  });

  it('returns an empty window when nothing is eligible', () => {
    expect(selectEvidenceWindow([], { nowMs: NOW })).toEqual([]);
    expect(
      selectEvidenceWindow([{ ...msg('u', -1, 'reporter', 'x'), undecryptable: true }], { nowMs: NOW })
    ).toEqual([]);
  });
});

describe('report categories', () => {
  it('has exactly the 11 backend categories', () => {
    expect(REPORT_CATEGORIES.map((c) => c.code).sort()).toEqual(
      [
        'FAKE_IMPERSONATION',
        'HARASSMENT',
        'HATE',
        'MINOR_SAFETY',
        'OFF_PLATFORM_HARM',
        'OTHER',
        'SCAM_FRAUD',
        'SELF_HARM_CONCERN',
        'SEXUAL_CONTENT_NONCONSENT',
        'SPAM_PROMOTION',
        'THREATS_VIOLENCE',
      ].sort()
    );
  });

  it('every category has a short title and a one-line description', () => {
    for (const c of REPORT_CATEGORIES) {
      expect(c.title.length).toBeGreaterThan(0);
      expect(c.description.length).toBeGreaterThan(0);
    }
  });

  it('OTHER requires details; no other category does', () => {
    for (const c of REPORT_CATEGORIES) {
      expect(c.requiresDetails).toBe(c.code === ReportCategory.OTHER);
    }
    expect(DETAILS_MAX_CHARS).toBe(2000);
  });

  it('alsoBlock defaults ON except SELF_HARM_CONCERN (OFF)', () => {
    expect(getCategoryMeta(ReportCategory.SELF_HARM_CONCERN).alsoBlockDefault).toBe(false);
    for (const c of REPORT_CATEGORIES) {
      if (c.code !== ReportCategory.SELF_HARM_CONCERN) expect(c.alsoBlockDefault).toBe(true);
    }
  });

  it('MINOR_SAFETY is the only category that hides evidence; SELF_HARM allows it', () => {
    expect(getCategoryMeta(ReportCategory.MINOR_SAFETY).evidenceEligible).toBe(false);
    expect(getCategoryMeta(ReportCategory.MINOR_SAFETY).minorSafety).toBe(true);
    expect(getCategoryMeta(ReportCategory.SELF_HARM_CONCERN).evidenceEligible).toBe(true);
    for (const c of REPORT_CATEGORIES) {
      if (c.code !== ReportCategory.MINOR_SAFETY) expect(c.evidenceEligible).toBe(true);
    }
  });

  it('only SELF_HARM_CONCERN is flagged as the self-harm support route', () => {
    for (const c of REPORT_CATEGORIES) {
      expect(c.selfHarm).toBe(c.code === ReportCategory.SELF_HARM_CONCERN);
    }
  });

  it('lists the not-reportable cases', () => {
    expect(NOT_REPORTABLE_CASES.length).toBeGreaterThanOrEqual(5);
  });
});
