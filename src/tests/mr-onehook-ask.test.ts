/**
 * "Ask Mr OneHook about messages and files": the pure rules (lib/mr-onehook-ask.ts) for what can be
 * selected, the limits (30 messages, 12,000 characters, files), what is sent, and the per-match record
 * of a refused history.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  ASK_FILE_TOO_LARGE_COPY,
  ASK_FILE_TYPE_COPY,
  DEFAULT_ASK_LIMITS,
  askCandidate,
  askCandidates,
  askCharacterLimitCopy,
  askConfirmTitle,
  askCountPhrase,
  askExcerptOnlyNotes,
  askFileLimitCopy,
  askMessageLimitCopy,
  askNeedsPro,
  askSelectionTotals,
  buildAskShare,
  mrOneHookReadsAttachment,
  isMessageHistoryNotAllowed,
  noteMessageHistoryNotAllowed,
  resetMessageHistoryPolicy,
  toggleAskSelection,
  type AskLimits,
  type AskMessageView,
} from '../lib/mr-onehook-ask';
import { frameAttachment, type AttachmentEnvelope } from '../lib/chat-attachments';
import { frameStructuredContent } from '../lib/chat-structured';
import { PartnerRestrictionGate } from '../lib/chat-timeline';

const MiB = 1024 * 1024;
const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const LIMITS: AskLimits = { ...DEFAULT_ASK_LIMITS, maxFiles: 3, maxFileBytes: 5 * MiB };
const OPTS = { historyAllowed: true, filesAllowed: true, limits: LIMITS };
/** Mr OneHook Pro: files are uploaded (at most 3). */
const PRO_SHARE = { uploadFiles: true, maxFiles: 3 };

const envelope = (over: Partial<AttachmentEnvelope> = {}): AttachmentEnvelope => ({
  v: 1,
  kind: 'file',
  objectKey: 'm1/obj',
  contentKey: 'a2V5',
  nonce: 'bm9uY2U=',
  mime: 'application/pdf',
  name: 'ticket.pdf',
  size: 1000,
  ...over,
});

let n = 0;
const msg = (over: Partial<AskMessageView> = {}): AskMessageView => {
  n += 1;
  return { messageId: `m${n}`, senderId: 'me', ciphertext: `hello ${n}`, timestamp: T0 + n * 60_000, status: 'SENT', ...over };
};

afterEach(() => resetMessageHistoryPolicy());

describe('what can be selected', () => {
  it('a readable text message, as self or match, trimmed', () => {
    expect(askCandidate(msg({ messageId: 'a', ciphertext: '  see you at 7  ', timestamp: T0 }), OPTS)).toEqual({
      messageId: 'a',
      speaker: 'self',
      timestamp: T0,
      text: 'see you at 7',
    });
    expect(askCandidate(msg({ senderId: 'peer-1' }), OPTS)?.speaker).toBe('match');
  });

  it('never: undecryptable, failed or sending, empty, the "[Unable to decrypt]" placeholder', () => {
    expect(askCandidate(msg({ undecryptable: true, ciphertext: '' }), OPTS)).toBeNull();
    expect(askCandidate(msg({ status: 'FAILED' }), OPTS)).toBeNull();
    expect(askCandidate(msg({ status: 'SENDING' }), OPTS)).toBeNull();
    expect(askCandidate(msg({ ciphertext: '   ' }), OPTS)).toBeNull();
    expect(askCandidate(msg({ ciphertext: '[Unable to decrypt]' }), OPTS)).toBeNull();
    // Locked, failed or sending attachments and locations too.
    expect(askCandidate(msg({ ciphertext: frameAttachment(envelope()), status: 'FAILED' }), OPTS)).toBeNull();
    expect(askCandidate(msg({ ciphertext: frameStructuredContent({ v: 1, type: 'location', lat: 1, lon: 2 }), status: 'SENDING' }), OPTS)).toBeNull();
  });

  it('every readable kind is a candidate, with T(m) as its excerpt', () => {
    const text = (ciphertext: string) => askCandidate(msg({ ciphertext }), OPTS)?.text;
    expect(text(frameStructuredContent({ v: 1, type: 'location', lat: 1, lon: 2, name: 'Cafe' }))).toBe('[Location] Cafe · 1,2');
    expect(text(frameStructuredContent({ v: 1, type: 'contact', displayName: 'X', phones: [{ value: '+1 5' }] }))).toBe(
      '[Contact] X · +1 5'
    );
    expect(
      text(
        frameStructuredContent({
          v: 1, type: 'live_location', sessionId: 'abcdefgh-1234', startedAt: T0, expiresAt: T0 + 60_000, lat: 1, lon: 2,
        })
      )
    ).toBe('[Live location] 1,2');
    expect(text(frameAttachment(envelope({ kind: 'image', name: 'a.jpg', mime: 'image/jpeg' })))).toBe('[Photo]');
    expect(text(frameAttachment(envelope({ kind: 'video', mime: 'video/mp4' })))).toBe('[Video]');
    expect(text(frameAttachment(envelope({ kind: 'audio', mime: 'audio/mp4' })))).toBe('[Voice note]');
    expect(text(frameStructuredContent({ v: 2, type: 'poll' }))).toBe('[Unsupported message]');
    // An attachment this build cannot read: its excerpt only, never a file.
    const unreadable = askCandidate(msg({ ciphertext: '\u0001{not json' }), OPTS);
    expect(unreadable?.text).toBe('[Attachment]');
    expect(unreadable?.file).toBeUndefined();
    expect(unreadable?.attachment).toBeUndefined();
  });

  it('a live location uses the newest position this device holds for its sender', () => {
    const start = frameStructuredContent({
      v: 1, type: 'live_location', sessionId: 'abcdefgh-1234', startedAt: T0, expiresAt: T0 + 60_000, lat: 1, lon: 2,
    });
    const livePosition = (id: string, mine: boolean) => (id === 'abcdefgh-1234' && !mine ? { lat: 1.000001, lon: 2.5 } : undefined);
    expect(askCandidate(msg({ ciphertext: start, senderId: 'peer-1' }), { ...OPTS, livePosition })?.text).toBe(
      '[Live location] 1.000001,2.5'
    );
    expect(askCandidate(msg({ ciphertext: start }), { ...OPTS, livePosition })?.text).toBe('[Live location] 1,2');
  });

  it('a photo or file: its excerpt is T(m) (caption included), and it is a file when files are allowed', () => {
    const file = askCandidate(msg({ ciphertext: frameAttachment(envelope()) }), OPTS);
    expect(file?.file?.name).toBe('ticket.pdf');
    expect(file?.attachment?.name).toBe('ticket.pdf');
    expect(file?.text).toBe('[File: ticket.pdf]');
    const captioned = askCandidate(msg({ ciphertext: frameAttachment(envelope({ kind: 'image', mime: 'image/png', caption: ' our table ' })) }), OPTS);
    expect(captioned?.text).toBe('[Photo] our table');
    expect(captioned?.file).toBeDefined();
    // Files off (Pro not available here): still selectable, as its excerpt only.
    const off = askCandidate(msg({ ciphertext: frameAttachment(envelope()) }), { ...OPTS, filesAllowed: false });
    expect(off?.text).toBe('[File: ticket.pdf]');
    expect(off && 'file' in off).toBe(false);
    expect(off?.attachment).toBeDefined();
    const captionOnly = askCandidate(msg({ ciphertext: frameAttachment(envelope({ caption: 'menu' })) }), {
      ...OPTS,
      filesAllowed: false,
    });
    expect(captionOnly?.text).toBe('[File: ticket.pdf] menu');
  });

  it('a file over 5 MB or of a type Mr OneHook does not read is selectable as its excerpt, never as a file', () => {
    const big = askCandidate(msg({ messageId: 'big', ciphertext: frameAttachment(envelope({ size: 5 * MiB + 1 })) }), OPTS)!;
    expect(big.file).toBeUndefined();
    expect(big.fileExcluded).toBe('too_large');
    expect(big.text).toBe('[File: ticket.pdf]');
    expect(toggleAskSelection([], 'big', new Map([['big', big]]), LIMITS).outcome).toBe('selected');
    const zip = askCandidate(msg({ messageId: 'zip', ciphertext: frameAttachment(envelope({ name: 'a.zip', mime: 'application/zip' })) }), OPTS)!;
    expect(zip.file).toBeUndefined();
    expect(zip.fileExcluded).toBe('unsupported_type');
    expect(toggleAskSelection([], 'zip', new Map([['zip', zip]]), LIMITS).outcome).toBe('selected');
  });

  it('history not allowed: no excerpt (messages or attachments) can be selected; files still can', () => {
    const opts = { ...OPTS, historyAllowed: false };
    expect(askCandidate(msg(), opts)).toBeNull();
    expect(askCandidate(msg({ ciphertext: frameStructuredContent({ v: 1, type: 'location', lat: 1, lon: 2 }) }), opts)).toBeNull();
    const captioned = askCandidate(msg({ ciphertext: frameAttachment(envelope({ caption: 'our table' })) }), opts);
    expect(captioned?.text).toBeUndefined();
    expect(captioned?.file).toBeDefined();
    // A file that could not go is refused with why.
    const big = askCandidate(msg({ messageId: 'big', ciphertext: frameAttachment(envelope({ size: 5 * MiB + 1 })) }), opts)!;
    expect(toggleAskSelection([], 'big', new Map([['big', big]]), LIMITS)).toEqual({
      outcome: 'refused',
      selected: [],
      notice: ASK_FILE_TOO_LARGE_COPY,
    });
    const zip = askCandidate(msg({ messageId: 'zip', ciphertext: frameAttachment(envelope({ mime: 'application/zip', name: 'a.zip' })) }), opts)!;
    expect(toggleAskSelection([], 'zip', new Map([['zip', zip]]), LIMITS)).toEqual({
      outcome: 'refused',
      selected: [],
      notice: ASK_FILE_TYPE_COPY,
    });
  });

  it("the partner's restriction applies to every kind: only my messages go", () => {
    const mine = msg({ messageId: 'mine', ciphertext: frameAttachment(envelope()) });
    const theirs = [
      msg({ messageId: 't-text', senderId: 'peer-1' }),
      msg({ messageId: 't-photo', senderId: 'peer-1', ciphertext: frameAttachment(envelope({ kind: 'image' })) }),
      msg({ messageId: 't-place', senderId: 'peer-1', ciphertext: frameStructuredContent({ v: 1, type: 'location', lat: 1, lon: 2 }) }),
      msg({ messageId: 't-card', senderId: 'peer-1', ciphertext: frameStructuredContent({ v: 1, type: 'contact', displayName: 'X' }) }),
    ];
    const restricted = PartnerRestrictionGate.shareableWithMrOneHook([mine, ...theirs], { saveMedia: false, export: false, mrOneHook: true });
    expect([...askCandidates(restricted, OPTS).keys()]).toEqual(['mine']);
    const open = PartnerRestrictionGate.shareableWithMrOneHook([mine, ...theirs], { saveMedia: false, export: false, mrOneHook: false });
    expect([...askCandidates(open, OPTS).keys()]).toEqual(['mine', 't-text', 't-photo', 't-place', 't-card']);
  });

  it('the types Mr OneHook reads', () => {
    for (const mime of ['image/jpeg', 'image/png', 'image/heic', 'application/pdf', 'text/plain', 'audio/webm;codecs=opus', 'audio/mp4', 'video/quicktime']) {
      expect(mrOneHookReadsAttachment({ mime, name: 'x' })).toBe(true);
    }
    for (const mime of ['application/zip', 'application/x-msdownload', 'audio/aac']) {
      expect(mrOneHookReadsAttachment({ mime, name: 'x.pdf' })).toBe(false);
    }
    expect(mrOneHookReadsAttachment({ mime: 'application/octet-stream', name: 'Plan.DOCX' })).toBe(true);
    expect(mrOneHookReadsAttachment({ mime: 'application/octet-stream', name: 'setup.exe' })).toBe(false);
  });

  it('a message over 4,000 characters is shortened, and marked so', () => {
    const c = askCandidate(msg({ ciphertext: 'x'.repeat(4500) }), OPTS)!;
    expect(c.text).toHaveLength(4000);
    expect(c.shortened).toBe(true);
  });

  it('askCandidates keeps only the selectable messages, by id', () => {
    const map = askCandidates([msg({ messageId: 'ok' }), msg({ messageId: 'bad', status: 'FAILED' })], OPTS);
    expect([...map.keys()]).toEqual(['ok']);
  });
});

describe('the limits', () => {
  it('30 messages at a time', () => {
    const views = Array.from({ length: 31 }, (_, i) => msg({ messageId: `t${i}`, ciphertext: `m${i}` }));
    const map = askCandidates(views, OPTS);
    let selected: string[] = [];
    for (let i = 0; i < 30; i++) selected = toggleAskSelection(selected, `t${i}`, map, LIMITS).selected;
    expect(selected).toHaveLength(30);
    expect(toggleAskSelection(selected, 't30', map, LIMITS)).toEqual({
      outcome: 'refused',
      selected,
      notice: askMessageLimitCopy(30),
    });
    expect(askMessageLimitCopy(30)).toBe('You can share up to 30 messages at a time.');
  });

  it('12,000 characters in all', () => {
    const views = [0, 1, 2, 3].map((i) => msg({ messageId: `c${i}`, ciphertext: String(i).repeat(4000) }));
    const map = askCandidates(views, OPTS);
    let selected: string[] = [];
    for (const id of ['c0', 'c1', 'c2']) selected = toggleAskSelection(selected, id, map, LIMITS).selected;
    expect(askSelectionTotals(selected, map)).toEqual({ messages: 3, files: 0, excerpts: 3, characters: 12000, uploads: 0 });
    const refused = toggleAskSelection(selected, 'c3', map, LIMITS);
    expect(refused).toEqual({ outcome: 'refused', selected, notice: askCharacterLimitCopy(12000) });
    expect(askCharacterLimitCopy(12000)).toBe(
      'Mr OneHook can read up to 12,000 characters of messages at a time. Deselect a message to add this one.'
    );
    // Deselecting always works and makes room again.
    const fewer = toggleAskSelection(selected, 'c0', map, LIMITS);
    expect(fewer).toEqual({ outcome: 'deselected', selected: ['c1', 'c2'] });
    expect(toggleAskSelection(fewer.selected, 'c3', map, LIMITS).outcome).toBe('selected');
  });

  it('past maxFiles a file is still selectable: it goes as its excerpt only', () => {
    const views = [0, 1, 2, 3].map((i) =>
      msg({ messageId: `f${i}`, ciphertext: frameAttachment(envelope({ name: `f${i}.pdf`, objectKey: `m1/${i}` })) })
    );
    const map = askCandidates(views, OPTS);
    let selected: string[] = [];
    for (const id of ['f0', 'f1', 'f2', 'f3']) selected = toggleAskSelection(selected, id, map, LIMITS).selected;
    expect(selected).toEqual(['f0', 'f1', 'f2', 'f3']);
    expect(askSelectionTotals(selected, map)).toEqual({
      messages: 0,
      files: 4,
      excerpts: 4,
      characters: 4 * '[File: f0.pdf]'.length,
      uploads: 4,
    });
    const share = buildAskShare(selected, map, PRO_SHARE);
    expect(share.files.map((f) => f.messageId)).toEqual(['f0', 'f1', 'f2']);
    expect(share.excerpts.map((e) => e.text)).toEqual(['[File: f0.pdf]', '[File: f1.pdf]', '[File: f2.pdf]', '[File: f3.pdf]']);
    expect(share.excerptOnly).toEqual([{ messageId: 'f3', name: 'f3.pdf', reason: 'over_limit' }]);
  });

  it('without an excerpt (history not allowed), files are refused past maxFiles', () => {
    const views = [0, 1, 2, 3].map((i) =>
      msg({ messageId: `f${i}`, ciphertext: frameAttachment(envelope({ name: `f${i}.pdf`, objectKey: `m1/${i}` })) })
    );
    const map = askCandidates(views, { ...OPTS, historyAllowed: false });
    let selected: string[] = [];
    for (const id of ['f0', 'f1', 'f2']) selected = toggleAskSelection(selected, id, map, LIMITS).selected;
    expect(askSelectionTotals(selected, map)).toEqual({ messages: 0, files: 3, excerpts: 0, characters: 0, uploads: 3 });
    expect(toggleAskSelection(selected, 'f3', map, LIMITS)).toEqual({
      outcome: 'refused',
      selected,
      notice: askFileLimitCopy(3),
    });
  });
});

describe('what is sent', () => {
  it('excerpts are oldest first with exactly speaker, sentAt (ISO-8601) and text; files with their sender', () => {
    const later = msg({ messageId: 'later', senderId: 'peer-1', ciphertext: 'Dinner at 8?', timestamp: T0 + 120_000 });
    const earlier = msg({ messageId: 'earlier', ciphertext: 'Hi!', timestamp: T0 });
    const file = msg({ messageId: 'file', senderId: 'peer-1', ciphertext: frameAttachment(envelope()), timestamp: T0 + 60_000 });
    const map = askCandidates([earlier, file, later], OPTS);
    const share = buildAskShare(['later', 'file', 'earlier'], map, PRO_SHARE);
    expect(share.excerpts).toEqual([
      { speaker: 'self', sentAt: new Date(T0).toISOString(), text: 'Hi!' },
      { speaker: 'match', sentAt: new Date(T0 + 60_000).toISOString(), text: '[File: ticket.pdf]' },
      { speaker: 'match', sentAt: new Date(T0 + 120_000).toISOString(), text: 'Dinner at 8?' },
    ]);
    for (const e of share.excerpts) expect(Object.keys(e).sort()).toEqual(['sentAt', 'speaker', 'text']);
    expect(share.files).toEqual([
      { messageId: 'file', envelope: envelope(), sender: 'match', timestamp: T0 + 60_000 },
    ]);
    expect(share.shortened).toEqual([]);
    expect(share.excerptOnly).toEqual([]);
  });

  it('a photo without a caption is the excerpt [Photo]; excerpts never carry a key', () => {
    const photo = msg({ messageId: 'p', ciphertext: frameAttachment(envelope({ kind: 'image', mime: 'image/jpeg', name: 'IMG.jpg' })) });
    const share = buildAskShare(['p'], askCandidates([photo], OPTS), PRO_SHARE);
    expect(share.excerpts.map((e) => e.text)).toEqual(['[Photo]']);
    const serialized = JSON.stringify(share.excerpts);
    for (const secret of ['a2V5', 'bm9uY2U=', 'm1/obj']) expect(serialized).not.toContain(secret);
  });

  it('without Pro: attachments go as their excerpts only, and the confirmation says Pro would send the files', () => {
    const text = msg({ messageId: 't', ciphertext: 'Dinner?' });
    const file = msg({ messageId: 'f', ciphertext: frameAttachment(envelope()) });
    const map = askCandidates([text, file], OPTS);
    const share = buildAskShare(['t', 'f'], map, { uploadFiles: false, maxFiles: 3 });
    expect(share.files).toEqual([]);
    expect(share.excerpts.map((e) => e.text)).toEqual(['Dinner?', '[File: ticket.pdf]']);
    expect(share.excerptOnly).toEqual([{ messageId: 'f', name: 'ticket.pdf', reason: 'needs_pro' }]);
    expect(askExcerptOnlyNotes(share, 3)).toEqual([
      {
        reason: 'needs_pro',
        text: 'ticket.pdf is shared as its description only (type, name and caption). Sharing the files themselves needs Mr OneHook Pro.',
      },
    ]);
    // It does not block: there is something to share.
    expect(askNeedsPro(askSelectionTotals(['t', 'f'], map), false)).toBe(false);
  });

  it('Pro not offered here: attachments go as their excerpts, without a Pro offer', () => {
    const map = askCandidates([msg({ messageId: 'f', ciphertext: frameAttachment(envelope()) })], { ...OPTS, filesAllowed: false });
    const share = buildAskShare(['f'], map, { uploadFiles: false, maxFiles: 3 });
    expect(share.excerptOnly).toEqual([{ messageId: 'f', name: 'ticket.pdf', reason: 'unavailable' }]);
    expect(askExcerptOnlyNotes(share, 3)).toEqual([
      { reason: 'unavailable', text: 'ticket.pdf is shared as its description only (type, name and caption), not the files themselves.' },
    ]);
  });

  it('Pro: a file that cannot go is still shared as its excerpt, and the confirmation says why', () => {
    const big = msg({ messageId: 'big', ciphertext: frameAttachment(envelope({ name: 'video.mov', mime: 'video/quicktime', size: 6 * MiB })) });
    const zip = msg({ messageId: 'zip', ciphertext: frameAttachment(envelope({ name: 'photos.zip', mime: 'application/zip' })) });
    const map = askCandidates([big, zip], OPTS);
    const share = buildAskShare(['big', 'zip'], map, PRO_SHARE);
    expect(share.files).toEqual([]);
    expect(share.excerpts.map((e) => e.text)).toEqual(['[File: video.mov]', '[File: photos.zip]']);
    expect(askExcerptOnlyNotes(share, 3).map((n) => n.text)).toEqual([
      'video.mov is over 5 MB, so it is shared as its description only.',
      'Mr OneHook can’t read the type of photos.zip, so it is shared as its description only.',
    ]);
    expect(askExcerptOnlyNotes({ excerptOnly: [{ messageId: 'a', name: 'a.pdf', reason: 'over_limit' }, { messageId: 'b', name: 'b.pdf', reason: 'over_limit' }] }, 3)).toEqual([
      { reason: 'over_limit', text: 'Only 3 files can go with one question, so a.pdf, b.pdf are shared as their descriptions only.' },
    ]);
  });

  it('only files that need Pro (no excerpt at all) still need Pro to ask', () => {
    const map = askCandidates([msg({ messageId: 'f', ciphertext: frameAttachment(envelope()) })], { ...OPTS, historyAllowed: false });
    const totals = askSelectionTotals(['f'], map);
    expect(askNeedsPro(totals, false)).toBe(true);
    expect(askNeedsPro(totals, true)).toBe(false);
  });

  it('records which excerpts were shortened', () => {
    const map = askCandidates([msg({ messageId: 'long', ciphertext: 'y'.repeat(5000) })], OPTS);
    expect(buildAskShare(['long'], map, PRO_SHARE).shortened).toEqual([0]);
  });

  it('titles and count phrases', () => {
    const e = { speaker: 'self' as const, sentAt: new Date(T0).toISOString(), text: 'x' };
    const f = { messageId: 'f', envelope: envelope(), sender: 'self' as const, timestamp: T0 };
    expect(askConfirmTitle({ excerpts: [e], files: [] })).toBe('Ask Mr OneHook about this message?');
    expect(askConfirmTitle({ excerpts: [e, e], files: [] })).toBe('Ask Mr OneHook about these 2 messages?');
    expect(askConfirmTitle({ excerpts: [], files: [f] })).toBe('Ask Mr OneHook about this file?');
    expect(askConfirmTitle({ excerpts: [e, e], files: [f] })).toBe('Ask Mr OneHook about these 2 messages and 1 file?');
    expect(askCountPhrase(0, 2)).toBe('2 files');
    expect(askCountPhrase(1, 0)).toBe('1 message');
  });
});

describe('matches whose history may not be used', () => {
  it('a refusal is remembered per match, for this page', () => {
    expect(isMessageHistoryNotAllowed('m1')).toBe(false);
    noteMessageHistoryNotAllowed('m1');
    noteMessageHistoryNotAllowed(undefined);
    expect(isMessageHistoryNotAllowed('m1')).toBe(true);
    expect(isMessageHistoryNotAllowed('m2')).toBe(false);
  });
});
