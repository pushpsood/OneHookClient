/**
 * The message text `T(m)`: one plain-text rendering of a chat message, used for Copy, every Ask
 * Mr.OneHook excerpt and every report evidence message.
 *
 * The contract is OneHookBackend/docs/chat-message-sharing.md ("The message text"). iOS, Android and web
 * produce it byte for byte the same, so a reviewer or Mr.OneHook reads the same text whichever app
 * shared it. Labels are English and are never localised.
 *
 *   text                      the text, unchanged
 *   image / video / audio     [Photo] / [Video] / [Voice note]
 *   file                      [File: <name>], or [File] when the name is blank
 *   + caption                 the label, a space, the trimmed caption
 *   unknown kind / newer v    [Attachment] (plus the caption, if it can be read)
 *   location                  [Location] name · address · <lat>,<lon> (present parts only)
 *   live location             [Live location] <lat>,<lon> (for Copy the newest position this device
 *                             holds; for Ask Mr.OneHook and report evidence the newest one Chat can
 *                             certify: the share's latest verified update while it runs, else the
 *                             start point)
 *   contact                   [Contact] name · organization · phones… · emails… (present parts only)
 *   unknown structured / v>1  [Unsupported message]
 *
 * Strings come from the decrypted payload, trimmed only: newlines inside a name, address or caption are
 * kept as they are (the bubble decoder in chat-structured.ts cleans them for display, which T(m) must not
 * inherit). Coordinates use the contract format (`formatLatLon`). Attachment content keys, object keys
 * and thumbnails never appear in the output.
 *
 * Pure and DOM-free.
 */
import { ATTACHMENT_ENVELOPE_VERSION, ATTACHMENT_FRAME_BYTE } from './chat-attachments';
import { STRUCTURED_CONTENT_VERSION, STRUCTURED_FRAME_BYTE, decodeStructuredFrame } from './chat-structured';
import { formatLatLon, googleMapsOpenUrl } from './map-links';

export const ATTACHMENT_LABEL = '[Attachment]';
export const UNSUPPORTED_MESSAGE_TEXT = '[Unsupported message]';

/** The separator between the present parts of a location or a contact. */
const PART_SEPARATOR = ' · ';

/** Call signals ride the same plaintext framing (0x02) but are not messages. */
const CALL_SIGNAL_FRAME_BYTE = 0x02;

/** Status wire values of a message that has no readable content yet (or never will). */
const UNSETTLED_STATUSES = new Set(['FAILED', 'SENDING']);

/** The body the chat shows in place of a message it could not read (see `useChatMessages`). */
const UNREADABLE_PLACEHOLDER = '[Unable to decrypt]';

export interface LatLon {
  lat: number;
  lon: number;
}

/** The newest decrypted position this device holds for a live share, by its `sessionId`. */
export type LiveSharePosition = (sessionId: string) => LatLon | undefined;

/** Same, for a chat message: the share's owner is the sender (`senderIsMe`) or the peer. */
export type LivePositionLookup = (sessionId: string, senderIsMe: boolean) => LatLon | undefined;

export interface MessageTextOptions {
  livePosition?: LiveSharePosition;
}

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A string field, trimmed; '' when absent, not a string, or blank. */
function part(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function joinParts(label: string, parts: readonly string[]): string {
  const present = parts.filter((p) => p.length > 0);
  return present.length > 0 ? `${label} ${present.join(PART_SEPARATOR)}` : label;
}

function entryValues(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const v = part((entry as Record<string, unknown>).value);
    if (v) out.push(v);
  }
  return out;
}

function attachmentLabel(raw: Record<string, unknown> | null): string {
  if (!raw || raw.v !== ATTACHMENT_ENVELOPE_VERSION) return ATTACHMENT_LABEL;
  switch (raw.kind) {
    case 'image':
      return '[Photo]';
    case 'video':
      return '[Video]';
    case 'audio':
      return '[Voice note]';
    case 'file': {
      const name = part(raw.name);
      return name ? `[File: ${name}]` : '[File]';
    }
    default:
      return ATTACHMENT_LABEL;
  }
}

function attachmentText(json: string): string {
  const raw = parseObject(json);
  const label = attachmentLabel(raw);
  const caption = raw ? part(raw.caption) : '';
  return caption ? `${label} ${caption}` : label;
}

function structuredText(plaintext: string, options: MessageTextOptions): string {
  const raw = parseObject(plaintext.slice(1));
  if (!raw || raw.v !== STRUCTURED_CONTENT_VERSION) return UNSUPPORTED_MESSAGE_TEXT;
  // A contact is rendered from whatever parts it has: one with none at all is `[Contact]`.
  if (raw.type === 'contact') {
    const name = part(raw.displayName) || [part(raw.givenName), part(raw.familyName)].filter(Boolean).join(' ');
    return joinParts('[Contact]', [name, part(raw.organization), ...entryValues(raw.phones), ...entryValues(raw.emails)]);
  }
  // Locations need valid coordinates; the decoder validates and rounds them to the contract's 6 decimals.
  const content = decodeStructuredFrame(plaintext);
  if (content?.type === 'location') {
    return joinParts('[Location]', [part(raw.name), part(raw.address), formatLatLon(content.lat, content.lon)]);
  }
  if (content?.type === 'live_location') {
    return liveLocationText(options.livePosition?.(content.sessionId) ?? content);
  }
  return UNSUPPORTED_MESSAGE_TEXT;
}

/** `T(m)` of a live location at `position`: `[Live location] <lat>,<lon>`. */
export function liveLocationText(position: LatLon): string {
  return `[Live location] ${formatLatLon(position.lat, position.lon)}`;
}

/**
 * `T(m)` for a decrypted message plaintext. Plain text is returned unchanged. Never throws.
 */
export function messageText(plaintext: string, options: MessageTextOptions = {}): string {
  const first = plaintext.charCodeAt(0);
  if (first === ATTACHMENT_FRAME_BYTE) return attachmentText(plaintext.slice(1));
  if (first === STRUCTURED_FRAME_BYTE) return structuredText(plaintext, options);
  return plaintext;
}

/** True when a plaintext is framed content `T(m)` renders (an attachment or structured content). */
export function isRenderableFrame(plaintext: string): boolean {
  const first = plaintext.charCodeAt(0);
  return first === ATTACHMENT_FRAME_BYTE || first === STRUCTURED_FRAME_BYTE;
}

/** The parts of a chat message (`useChatMessages`) the sharing rules read. */
export interface ShareableMessageView {
  /** The decrypted body (the chat stores the plaintext in `ciphertext`). */
  ciphertext: string;
  senderId: string;
  undecryptable?: boolean;
  status?: string | null;
}

/**
 * `T(m)` for a chat message, or null when it has no readable content: a locked or undecryptable
 * message, a failed or sending one, the "can't be shown" placeholder, a call signal, or an empty body.
 * Copy, Ask Mr.OneHook and report evidence offer only messages with a non-null text.
 */
export function readableMessageText(message: ShareableMessageView, livePosition?: LivePositionLookup): string | null {
  if (message.undecryptable) return null;
  if (message.status && UNSETTLED_STATUSES.has(message.status.toUpperCase())) return null;
  const body = message.ciphertext ?? '';
  if (body.charCodeAt(0) === CALL_SIGNAL_FRAME_BYTE) return null;
  if (!body.trim() || body.trim() === UNREADABLE_PLACEHOLDER) return null;
  const senderIsMe = message.senderId === 'me';
  return messageText(body, {
    livePosition: livePosition ? (sessionId) => livePosition(sessionId, senderIsMe) : undefined,
  });
}

/**
 * The position a location or live-location message points at (the live share's newest one), for the
 * Google Maps link Copy adds. Null for every other kind, and for a payload this build cannot read.
 */
export function messageMapTarget(plaintext: string, options: MessageTextOptions = {}): LatLon | null {
  const content = decodeStructuredFrame(plaintext);
  if (content?.type === 'location') return { lat: content.lat, lon: content.lon };
  if (content?.type === 'live_location') {
    const position = options.livePosition?.(content.sessionId) ?? content;
    return { lat: position.lat, lon: position.lon };
  }
  return null;
}

/**
 * The plain text single-message Copy puts on the clipboard (chat-message-sharing.md, "Copy"): `T(m)`,
 * and for a location or live location a newline and the Google Maps link. Every other kind is `T(m)`.
 */
export function messageCopyText(plaintext: string, options: MessageTextOptions = {}): string {
  const text = messageText(plaintext, options);
  const target = messageMapTarget(plaintext, options);
  return target ? `${text}\n${googleMapsOpenUrl(target)}` : text;
}
