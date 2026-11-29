/**
 * The shared message text `T(m)` (lib/chat-message-text.ts) against OneHookBackend/docs/
 * chat-message-sharing.md, "The message text": every example in the doc verbatim, the blank-part,
 * unknown-kind, `[File]` and newest-live-position rules, and the Copy text (T(m) + Google Maps link).
 */
import { describe, expect, it } from 'vitest';
import {
  messageCopyText,
  messageText,
  readableMessageText,
  type LiveSharePosition,
} from '../lib/chat-message-text';
import { frameAttachment, type AttachmentEnvelope } from '../lib/chat-attachments';
import { frameStructuredContent } from '../lib/chat-structured';

const SESSION = '3f2b7c1e-8a4d-4c55-9e0a-1b2c3d4e5f60';
const T0 = 1794700000000;

const envelope = (over: Partial<AttachmentEnvelope> = {}): AttachmentEnvelope => ({
  v: 1,
  kind: 'image',
  objectKey: 'match-1/obj',
  contentKey: 'U0VDUkVUX0tFWQ==',
  nonce: 'bm9uY2U=',
  mime: 'image/jpeg',
  name: 'IMG_0001.jpg',
  size: 1000,
  ...over,
});
const attachment = (over: Partial<AttachmentEnvelope> = {}) => frameAttachment(envelope(over));
/** An attachment frame with any JSON (for unknown kinds and newer versions). */
const rawAttachment = (json: Record<string, unknown>) => `\u0001${JSON.stringify(json)}`;
const structured = (payload: Record<string, unknown>) => frameStructuredContent(payload);
const location = (extra: Record<string, unknown> = {}) =>
  structured({ v: 1, type: 'location', lat: 12.9716, lon: 77.5946, accuracyM: 14, capturedAt: T0, ...extra });
const liveStart = (extra: Record<string, unknown> = {}) =>
  structured({
    v: 1,
    type: 'live_location',
    sessionId: SESSION,
    startedAt: T0,
    expiresAt: T0 + 3_600_000,
    lat: 12.9716,
    lon: 77.5946,
    accuracyM: 14,
    ...extra,
  });
const contact = (extra: Record<string, unknown> = {}) =>
  structured({
    v: 1,
    type: 'contact',
    displayName: 'Asha Rao',
    givenName: 'Asha',
    familyName: 'Rao',
    organization: 'Acme Studio',
    phones: [{ label: 'mobile', value: '+91 98765 43210' }],
    emails: [{ label: 'home', value: 'asha@example.com' }],
    ...extra,
  });

describe('T(m): every example in chat-message-sharing.md, verbatim', () => {
  it('[Photo]', () => {
    expect(messageText(attachment())).toBe('[Photo]');
  });
  it('[Photo] Sunset from the terrace', () => {
    expect(messageText(attachment({ caption: 'Sunset from the terrace' }))).toBe('[Photo] Sunset from the terrace');
  });
  it('[Voice note]', () => {
    expect(messageText(attachment({ kind: 'audio', mime: 'audio/mp4', name: 'voice.m4a' }))).toBe('[Voice note]');
  });
  it('[File: Itinerary.pdf] Our plan for Sunday', () => {
    expect(
      messageText(attachment({ kind: 'file', mime: 'application/pdf', name: 'Itinerary.pdf', caption: 'Our plan for Sunday' }))
    ).toBe('[File: Itinerary.pdf] Our plan for Sunday');
  });
  it('[Location] Cafe Mocha · 12 MG Road, Bengaluru · 12.9716,77.5946', () => {
    expect(messageText(location({ name: 'Cafe Mocha', address: '12 MG Road, Bengaluru' }))).toBe(
      '[Location] Cafe Mocha · 12 MG Road, Bengaluru · 12.9716,77.5946'
    );
  });
  it('[Location] 12.9716,77.5946', () => {
    expect(messageText(location())).toBe('[Location] 12.9716,77.5946');
  });
  it('[Live location] 12.971812,77.594901', () => {
    const newest: LiveSharePosition = (id) => (id === SESSION ? { lat: 12.971812, lon: 77.594901 } : undefined);
    expect(messageText(liveStart(), { livePosition: newest })).toBe('[Live location] 12.971812,77.594901');
  });
  it('[Contact] Asha Rao · Acme Studio · +91 98765 43210 · asha@example.com', () => {
    expect(messageText(contact())).toBe('[Contact] Asha Rao · Acme Studio · +91 98765 43210 · asha@example.com');
  });
});

describe('T(m): the table', () => {
  it('plain text is returned unchanged', () => {
    expect(messageText('  see you at 7\n')).toBe('  see you at 7\n');
    expect(messageText('{"v":1,"kind":"image"}')).toBe('{"v":1,"kind":"image"}');
  });

  it('video, and every attachment label with a trimmed caption', () => {
    expect(messageText(attachment({ kind: 'video', mime: 'video/mp4', name: 'clip.mp4' }))).toBe('[Video]');
    expect(messageText(attachment({ kind: 'video', caption: '  first dance \n' }))).toBe('[Video] first dance');
    expect(messageText(attachment({ kind: 'audio', caption: ' listen ' }))).toBe('[Voice note] listen');
  });

  it('[File: <name>], or [File] when the name is blank', () => {
    expect(messageText(attachment({ kind: 'file', name: '  Itinerary.pdf  ' }))).toBe('[File: Itinerary.pdf]');
    expect(messageText(rawAttachment({ ...envelope({ kind: 'file' }), name: '   ' }))).toBe('[File]');
    expect(messageText(rawAttachment({ ...envelope({ kind: 'file' }), name: '' }))).toBe('[File]');
    expect(messageText(rawAttachment({ ...envelope({ kind: 'file', caption: 'notes' }), name: '' }))).toBe('[File] notes');
  });

  it('an unknown attachment kind or a newer envelope version is [Attachment], plus the caption', () => {
    expect(messageText(rawAttachment({ ...envelope(), kind: 'sticker' }))).toBe('[Attachment]');
    expect(messageText(rawAttachment({ ...envelope(), kind: 'sticker', caption: ' hi ' }))).toBe('[Attachment] hi');
    expect(messageText(rawAttachment({ ...envelope(), v: 2 }))).toBe('[Attachment]');
    expect(messageText(rawAttachment({ ...envelope(), v: 2, caption: 'from the future' }))).toBe('[Attachment] from the future');
    // Unreadable JSON: no caption can be read.
    expect(messageText('\u0001{not json')).toBe('[Attachment]');
  });

  it('never carries the content key, object key, nonce or thumbnail', () => {
    const out = messageText(attachment({ thumbnail: 'VEhVTUI=', caption: 'x' }));
    for (const secret of ['U0VDUkVUX0tFWQ==', 'match-1/obj', 'bm9uY2U=', 'VEhVTUI=']) expect(out).not.toContain(secret);
  });

  it('an unknown structured type, v > 1 or malformed JSON is [Unsupported message]', () => {
    expect(messageText(structured({ v: 1, type: 'poll', question: 'Friday?' }))).toBe('[Unsupported message]');
    expect(messageText(structured({ v: 2, type: 'location', lat: 1, lon: 2 }))).toBe('[Unsupported message]');
    expect(messageText(structured({ v: 2, type: 'contact', displayName: 'X' }))).toBe('[Unsupported message]');
    expect(messageText('\u0003not json')).toBe('[Unsupported message]');
    // A live update is not a message.
    expect(messageText(structured({ v: 1, type: 'live_location_update', sessionId: SESSION, lat: 1, lon: 2, at: T0 }))).toBe(
      '[Unsupported message]'
    );
    // A location without valid coordinates cannot be read.
    expect(messageText(structured({ v: 1, type: 'location', lat: 91, lon: 2 }))).toBe('[Unsupported message]');
  });
});

describe('T(m): the rules', () => {
  it('coordinates: at most 6 decimals, no trailing zeros, no exponent, no space after the comma', () => {
    expect(messageText(location({ lat: 12.97160049, lon: 77.5 }))).toBe('[Location] 12.9716,77.5');
    expect(messageText(location({ lat: -0.0000001, lon: 0.000001 }))).toBe('[Location] 0,0.000001');
    expect(messageText(location({ lat: -33.8688197, lon: 151.2092956 }))).toBe('[Location] -33.86882,151.209296');
  });

  it('blank parts are skipped with their separator', () => {
    expect(messageText(location({ name: '  ', address: '12 MG Road' }))).toBe('[Location] 12 MG Road · 12.9716,77.5946');
    expect(messageText(location({ name: 'Cafe Mocha', address: '' }))).toBe('[Location] Cafe Mocha · 12.9716,77.5946');
    expect(messageText(contact({ organization: ' ', phones: [{ value: ' ' }, { value: '+1 555' }], emails: [] }))).toBe(
      '[Contact] Asha Rao · +1 555'
    );
  });

  it('a contact with no parts at all is [Contact]', () => {
    expect(messageText(structured({ v: 1, type: 'contact', displayName: '  ', phones: [], emails: [] }))).toBe('[Contact]');
    expect(messageText(structured({ v: 1, type: 'contact' }))).toBe('[Contact]');
  });

  it('a contact: the display name, else givenName familyName; then organization, every phone, every email, in order', () => {
    expect(
      messageText(
        contact({
          displayName: '',
          phones: [{ value: '+91 1' }, { label: 'work', value: '+91 2' }],
          emails: [{ value: 'a@x.com' }, { value: 'b@x.com' }],
        })
      )
    ).toBe('[Contact] Asha Rao · Acme Studio · +91 1 · +91 2 · a@x.com · b@x.com');
    expect(messageText(contact({ displayName: undefined, familyName: undefined }))).toBe(
      '[Contact] Asha · Acme Studio · +91 98765 43210 · asha@example.com'
    );
    // Organization alone is not used as the name.
    expect(messageText(structured({ v: 1, type: 'contact', organization: 'Acme Studio' }))).toBe('[Contact] Acme Studio');
  });

  it('newlines inside a name, address or caption are kept; the label is never repeated', () => {
    expect(messageText(location({ name: 'Cafe\nMocha', address: 'Floor 2\n12 MG Road' }))).toBe(
      '[Location] Cafe\nMocha · Floor 2\n12 MG Road · 12.9716,77.5946'
    );
    expect(messageText(attachment({ caption: 'line one\nline two' }))).toBe('[Photo] line one\nline two');
    expect(messageText(contact({ displayName: 'Asha\nRao', organization: undefined, phones: [], emails: [] }))).toBe(
      '[Contact] Asha\nRao'
    );
  });

  it('a live location: the newest position this device holds, else the start message point', () => {
    expect(messageText(liveStart())).toBe('[Live location] 12.9716,77.5946');
    expect(messageText(liveStart(), { livePosition: () => undefined })).toBe('[Live location] 12.9716,77.5946');
    const newest: LiveSharePosition = (id) => (id === SESSION ? { lat: 12.9718, lon: 77.5949 } : undefined);
    expect(messageText(liveStart(), { livePosition: newest })).toBe('[Live location] 12.9718,77.5949');
    // Another session's position never moves this one.
    expect(messageText(liveStart({ sessionId: 'aaaaaaaa-0000' }), { livePosition: newest })).toBe(
      '[Live location] 12.9716,77.5946'
    );
  });
});

describe('readableMessageText: which messages have readable content', () => {
  const view = (ciphertext: string, over: Record<string, unknown> = {}) => ({ ciphertext, senderId: 'me', status: 'SENT', ...over });

  it('every readable kind renders T(m)', () => {
    expect(readableMessageText(view('hello'))).toBe('hello');
    expect(readableMessageText(view(attachment()))).toBe('[Photo]');
    expect(readableMessageText(view(location()))).toBe('[Location] 12.9716,77.5946');
    expect(readableMessageText(view(contact()))).toContain('[Contact] Asha Rao');
  });

  it('none for locked, failed, sending, empty, the "[Unable to decrypt]" placeholder or a call signal', () => {
    expect(readableMessageText(view('', { undecryptable: true }))).toBeNull();
    expect(readableMessageText(view('hello', { status: 'FAILED' }))).toBeNull();
    expect(readableMessageText(view('hello', { status: 'sending' }))).toBeNull();
    expect(readableMessageText(view('   '))).toBeNull();
    expect(readableMessageText(view('[Unable to decrypt]'))).toBeNull();
    expect(readableMessageText(view('\u0002{"sdp":"v=0"}'))).toBeNull();
  });

  it('a live location looks up the share of its sender (me or the peer)', () => {
    const calls: Array<[string, boolean]> = [];
    const lookup = (id: string, mine: boolean) => {
      calls.push([id, mine]);
      return mine ? { lat: 1.5, lon: 2.5 } : { lat: 3.5, lon: 4.5 };
    };
    expect(readableMessageText(view(liveStart()), lookup)).toBe('[Live location] 1.5,2.5');
    expect(readableMessageText(view(liveStart(), { senderId: 'peer-1' }), lookup)).toBe('[Live location] 3.5,4.5');
    expect(calls).toEqual([
      [SESSION, true],
      [SESSION, false],
    ]);
  });
});

describe('messageCopyText: the single-message Copy text', () => {
  it('a location or live location: T(m), a newline, then the Google Maps link', () => {
    expect(messageCopyText(location({ name: 'Cafe Mocha' }))).toBe(
      '[Location] Cafe Mocha · 12.9716,77.5946\nhttps://www.google.com/maps/search/?api=1&query=12.9716,77.5946'
    );
    const newest: LiveSharePosition = () => ({ lat: 12.971812, lon: 77.594901 });
    expect(messageCopyText(liveStart(), { livePosition: newest })).toBe(
      '[Live location] 12.971812,77.594901\nhttps://www.google.com/maps/search/?api=1&query=12.971812,77.594901'
    );
  });

  it('every other kind: T(m)', () => {
    expect(messageCopyText('hello')).toBe('hello');
    expect(messageCopyText(attachment({ kind: 'file', name: 'a.pdf' }))).toBe('[File: a.pdf]');
    expect(messageCopyText(attachment({ kind: 'video' }))).toBe('[Video]');
    expect(messageCopyText(contact())).toBe('[Contact] Asha Rao · Acme Studio · +91 98765 43210 · asha@example.com');
    expect(messageCopyText(structured({ v: 9, type: 'location', lat: 1, lon: 2 }))).toBe('[Unsupported message]');
  });
});
