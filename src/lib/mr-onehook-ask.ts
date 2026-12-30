/**
 * "Ask Mr OneHook about messages and files" in a match chat (mirrors iOS `ChatMessageSelection` and
 * `MrOneHookAskContext`; the contract is OneHookBackend/docs/chat-message-sharing.md, "Ask Mr.OneHook").
 *
 * The member switches the conversation into select mode, ticks any readable messages (text, photos,
 * videos, voice notes, files, locations, live locations, contacts), sees exactly what would be shared,
 * and confirms. Only then does this match's Mr OneHook chat open with the messages attached to the next
 * question as `ephemeralMessageContext` (`userConfirmed: true`) and, with Mr OneHook Pro, the files as
 * `attachmentIds`.
 *
 * Every selected message is an excerpt whose text is the shared message text `T(m)` (chat-message-text.ts),
 * so a photo without a caption is the excerpt `[Photo]`. With Pro the attachment file itself is uploaded
 * too (at most 3, 5 MiB each, in a type Mr OneHook reads); a file that cannot go is still shared as its
 * excerpt. Without Pro an attachment is shared as its excerpt only.
 *
 * Message franking (OneHookBackend/docs/message-franking.md §7): only VERIFIABLE messages can be selected
 * (their franking commitment checked out when this device opened them); any other readable message is
 * listed but refused with "This message can't be verified". On confirm the messages are certified by
 * the Chat service and only the certificates go to Mr OneHook; each match-chat file is uploaded with
 * its match and message ids only and bound to its certified message in the chat turn. A live location is
 * the newest position Chat can certify: the share's latest verified update while it runs (its proof
 * carries `liveUpdate`, message-franking.md §6a), else its start point; the confirmation shows exactly
 * that position.
 *
 * The rules (what can be selected, the limits, what is sent) are pure and unit-tested here; ChatView
 * owns the mode and the telemetry. Nothing in this module touches the network or storage, except the
 * small in-memory record of matches whose history Mr OneHook may not use (see the end of the file).
 */
import { useSyncExternalStore } from 'react';
import type { ExcerptSpeaker } from 'onehook-mr-onehook-client';
import { decodeMessagePlaintext, type AttachmentEnvelope } from './chat-attachments';
import { readableMessageText } from './chat-message-text';
import { liveUpdateForMessage, type LiveUpdateLookup } from './live-location-franking';
import { DEFAULT_EXCERPT_BOUNDS, type SelectedExcerpt } from './mr-onehook-excerpts';
import type { FrankingMaterial } from './message-franking';
import {
  CANT_BE_VERIFIED_COPY,
  CertificatePurpose,
  certifiableMessage,
  certifyMessages,
  type CertifiableMessage,
  type CertifyDeps,
} from './message-certify';

/** The limits of one question: the excerpt limits mirror the server's (30 messages, 12,000 characters). */
export interface AskLimits {
  maxMessages: number;
  maxTotalCharacters: number;
  /** One message longer than this is shortened (the server's per-text limit). */
  maxMessageCharacters: number;
  maxFiles: number;
  maxFileBytes: number;
}

export const DEFAULT_ASK_LIMITS: Omit<AskLimits, 'maxFiles' | 'maxFileBytes'> = {
  maxMessages: DEFAULT_EXCERPT_BOUNDS.maxMessages,
  maxTotalCharacters: DEFAULT_EXCERPT_BOUNDS.maxTotalCharacters,
  maxMessageCharacters: DEFAULT_EXCERPT_BOUNDS.maxMessageCharacters,
};

/** Why an attachment cannot be uploaded to Mr OneHook even with Pro. */
export type AskFileExclusion = 'too_large' | 'unsupported_type';

/** One message of the conversation that can be selected. */
export interface AskCandidate {
  messageId: string;
  speaker: ExcerptSpeaker;
  /** Epoch ms. */
  timestamp: number;
  /** The excerpt Mr OneHook would read: `T(m)`, trimmed, at most `maxMessageCharacters`. Absent when
   * the match does not allow its history to be used. */
  text?: string;
  /** The text was cut to `maxMessageCharacters`. */
  shortened?: boolean;
  /** The message is a photo, video, voice note or file (its decrypted envelope). */
  attachment?: AttachmentEnvelope;
  /** The attachment Mr OneHook Pro can upload too (only when files are offered in this environment). */
  file?: AttachmentEnvelope;
  /** Why the attachment cannot be uploaded (only when files are offered in this environment). */
  fileExcluded?: AskFileExclusion;
  /**
   * What Chat certifies for this message. Absent: the message can't be verified (no valid commitment),
   * so it is listed but cannot be selected.
   */
  certifiable?: CertifiableMessage;
}

/** The parts of a chat message (`useChatMessages`) the rules read. */
export interface AskMessageView {
  messageId: string;
  senderId: string;
  /** The decrypted body (the chat stores the plaintext in `ciphertext`). */
  ciphertext: string;
  timestamp: number;
  undecryptable?: boolean;
  status?: string;
  /** The franking commitment verified when this device opened the message. */
  verifiable?: boolean;
  franking?: FrankingMaterial;
}

export interface AskCandidateOptions {
  /** The match allows Mr OneHook to use its messages. When false no excerpt can be selected. */
  historyAllowed: boolean;
  /** Attachment files can be uploaded (Mr OneHook Pro is available in this environment). */
  filesAllowed: boolean;
  limits: Pick<AskLimits, 'maxMessageCharacters' | 'maxFileBytes'>;
  /**
   * The latest verified update of each running live share (lib/live-location.ts
   * `certifiedLiveUpdates`). Absent or empty: every live location is its start point.
   */
  liveUpdate?: LiveUpdateLookup;
}

// The types Mr OneHook reads (mr-onehook-pro.md, "Attachments"): images, Office documents and PDF, text,
// audio and video. Anything else is refused server-side (415), so it is shared as its excerpt only.
const READABLE_MIME_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'text/markdown', 'text/x-markdown', 'text/csv', 'text/tab-separated-values', 'text/vtt',
  'application/x-subrip', 'text/srt', 'application/json',
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/wav', 'audio/x-wav', 'audio/wave',
  'audio/ogg', 'audio/flac', 'audio/x-flac', 'audio/webm',
  'video/mp4', 'video/quicktime', 'video/webm',
]);
const READABLE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md', 'csv',
  'tsv', 'vtt', 'srt', 'json', 'mp3', 'm4a', 'wav', 'ogg', 'flac', 'webm', 'mp4', 'mov',
]);
const GENERIC_MIME_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

/** True when Mr OneHook reads this attachment's type (by its MIME type, or its extension when generic). */
export function mrOneHookReadsAttachment(envelope: Pick<AttachmentEnvelope, 'mime' | 'name'>): boolean {
  const mime = (envelope.mime ?? '').split(';')[0].trim().toLowerCase();
  if (READABLE_MIME_TYPES.has(mime)) return true;
  if (!GENERIC_MIME_TYPES.has(mime)) return false;
  const dot = (envelope.name ?? '').lastIndexOf('.');
  return dot >= 0 && READABLE_EXTENSIONS.has(envelope.name.slice(dot + 1).toLowerCase());
}

/**
 * The message as something that can be selected, or null when it has nothing Mr OneHook may see.
 *
 * Its text is `T(m)` exactly as Chat certifies it (a live location at its held verified update, which
 * its proof carries as `liveUpdate`, else at its start point). A readable
 * message that is not verifiable is still a candidate, without `certifiable`, so the select mode can say
 * "This message can't be verified" instead of silently leaving it out.
 *
 * Every readable message is a candidate, whatever its kind; never one this device could not decrypt, a
 * failed or sending one, an empty one or a "can't be shown" placeholder (`readableMessageText`). Its
 * excerpt is `T(m)`. When files are offered, an attachment also carries the file Pro would upload, or
 * why it cannot be uploaded. When the match does not allow its history, only files can be selected (an
 * attachment that could not be uploaded is still listed, and refused with a notice). Call events are not
 * messages and never reach this function.
 */
export function askCandidate(message: AskMessageView, options: AskCandidateOptions): AskCandidate | null {
  // A live location is the position Chat will certify: its latest verified update while the share runs
  // (sent as the proof's `liveUpdate`), else its start point. Never the unverified newest pin.
  const update = liveUpdateForMessage(message.ciphertext, message.senderId === 'me', options.liveUpdate);
  const text = readableMessageText(message, update ? () => update : undefined);
  if (text === null) return null;
  let attachment: AttachmentEnvelope | undefined;
  try {
    const decoded = decodeMessagePlaintext(message.ciphertext);
    if (decoded.type === 'attachment') attachment = decoded.envelope;
  } catch {
    attachment = undefined; // an attachment this build cannot read: its excerpt (`[Attachment]`) only
  }
  const speaker: ExcerptSpeaker = message.senderId === 'me' ? 'self' : 'match';
  const candidate: AskCandidate = { messageId: message.messageId, speaker, timestamp: message.timestamp };
  const certifiable = certifiableMessage(update ? { ...message, liveUpdate: update.franking } : message);
  if (certifiable) candidate.certifiable = certifiable;
  if (options.historyAllowed) {
    const trimmed = text.trim();
    const max = options.limits.maxMessageCharacters;
    if (trimmed.length > max) {
      candidate.text = trimmed.slice(0, max);
      candidate.shortened = true;
    } else if (trimmed) {
      candidate.text = trimmed;
    }
  }
  if (attachment) {
    candidate.attachment = attachment;
    if (options.filesAllowed) {
      if (attachment.size > options.limits.maxFileBytes) candidate.fileExcluded = 'too_large';
      else if (!mrOneHookReadsAttachment(attachment)) candidate.fileExcluded = 'unsupported_type';
      else candidate.file = attachment;
    }
  }
  return candidate.text || candidate.file || candidate.fileExcluded ? candidate : null;
}

/** The selectable messages of a conversation, by message id (in conversation order). */
export function askCandidates(
  messages: readonly AskMessageView[],
  options: AskCandidateOptions,
): Map<string, AskCandidate> {
  const map = new Map<string, AskCandidate>();
  for (const message of messages) {
    const candidate = askCandidate(message, options);
    if (candidate) map.set(message.messageId, candidate);
  }
  return map;
}

/** What is selected, in numbers (for the bar and the limits). */
export interface AskSelectionTotals {
  /** Selected messages that are not attachments (text, locations, contacts). */
  messages: number;
  /** Selected photos, videos, voice notes and files. */
  files: number;
  /** Selected messages with an excerpt (the 30-message limit). */
  excerpts: number;
  /** Characters of those excerpts (the 12,000-character limit). */
  characters: number;
  /** Selected attachments Pro can upload (the file limit). */
  uploads: number;
}

export function askSelectionTotals(
  selected: readonly string[],
  candidates: ReadonlyMap<string, AskCandidate>,
): AskSelectionTotals {
  const totals: AskSelectionTotals = { messages: 0, files: 0, excerpts: 0, characters: 0, uploads: 0 };
  for (const id of selected) {
    const candidate = candidates.get(id);
    if (!candidate) continue;
    if (candidate.attachment) totals.files += 1;
    else totals.messages += 1;
    if (candidate.text) {
      totals.excerpts += 1;
      totals.characters += candidate.text.length;
    }
    if (candidate.file) totals.uploads += 1;
  }
  return totals;
}

export const askMessageLimitCopy = (max: number) => `You can share up to ${max} messages at a time.`;
export const askCharacterLimitCopy = (max: number) =>
  `Mr OneHook can read up to ${max.toLocaleString('en-US')} characters of messages at a time. Deselect a message to add this one.`;
export const askFileLimitCopy = (max: number) => `You can share up to ${max} files at a time.`;
export const ASK_FILE_TOO_LARGE_COPY = 'Files over 5 MB can’t be shared with Mr OneHook.';
export const ASK_FILE_TYPE_COPY = 'Mr OneHook can’t read this type of file.';

/** Why message selection is off for a match whose history Mr OneHook may not use. */
export const ASK_HISTORY_NOT_ALLOWED_COPY =
  "This match doesn't allow Mr OneHook to use your conversation, so messages can't be selected.";

export type AskToggleResult =
  | { outcome: 'selected' | 'deselected'; selected: string[] }
  | { outcome: 'refused'; selected: string[]; notice: string };

/**
 * Selects or deselects one message. Deselecting always works; selecting needs a selectable message and
 * room under the excerpt limits (messages, characters). A file with an excerpt is never refused for the
 * file limit: past it, the file goes as its excerpt only (the confirmation says so). A refusal leaves
 * the selection unchanged and says why.
 */
export function toggleAskSelection(
  selected: readonly string[],
  messageId: string,
  candidates: ReadonlyMap<string, AskCandidate>,
  limits: AskLimits,
): AskToggleResult {
  if (selected.includes(messageId)) {
    return { outcome: 'deselected', selected: selected.filter((id) => id !== messageId) };
  }
  const candidate = candidates.get(messageId);
  if (!candidate) return { outcome: 'refused', selected: [...selected], notice: 'This message can’t be selected.' };
  if (!candidate.certifiable) return { outcome: 'refused', selected: [...selected], notice: CANT_BE_VERIFIED_COPY };
  if (!candidate.text && !candidate.file) {
    const notice = candidate.fileExcluded === 'unsupported_type' ? ASK_FILE_TYPE_COPY : ASK_FILE_TOO_LARGE_COPY;
    return { outcome: 'refused', selected: [...selected], notice };
  }
  const totals = askSelectionTotals(selected, candidates);
  if (candidate.text) {
    if (totals.excerpts >= limits.maxMessages) {
      return { outcome: 'refused', selected: [...selected], notice: askMessageLimitCopy(limits.maxMessages) };
    }
    if (totals.characters + candidate.text.length > limits.maxTotalCharacters) {
      return { outcome: 'refused', selected: [...selected], notice: askCharacterLimitCopy(limits.maxTotalCharacters) };
    }
  } else if (candidate.file && totals.uploads >= limits.maxFiles) {
    return { outcome: 'refused', selected: [...selected], notice: askFileLimitCopy(limits.maxFiles) };
  }
  return { outcome: 'selected', selected: [...selected, messageId] };
}

/** A file to upload with the question (decrypted on this device once the member confirms). */
export interface AskShareFile {
  messageId: string;
  envelope: AttachmentEnvelope;
  sender: ExcerptSpeaker;
  timestamp: number;
}

/**
 * Why a selected attachment goes as its excerpt only:
 *  - `needs_pro`: the member does not have Mr OneHook Pro;
 *  - `unavailable`: files cannot be uploaded in this environment (Pro is not offered);
 *  - `too_large` / `unsupported_type`: Mr OneHook cannot take this file, even with Pro;
 *  - `over_limit`: more files than one question can carry (the oldest go).
 */
export type AskExcerptOnlyReason = 'needs_pro' | 'unavailable' | AskFileExclusion | 'over_limit';

export interface AskExcerptOnly {
  messageId: string;
  /** The file's name, for the confirmation. */
  name: string;
  reason: AskExcerptOnlyReason;
}

/** Exactly what the confirmation shows and what is sent: the excerpts and files, oldest first. */
export interface AskShare {
  excerpts: SelectedExcerpt[];
  files: AskShareFile[];
  /** Indexes (into `excerpts`) of the texts cut to the per-message limit. */
  shortened: number[];
  /** Selected attachments whose file does not go (each is still shared as its excerpt). */
  excerptOnly: AskExcerptOnly[];
}

export interface AskShareOptions {
  /** The member has Mr OneHook Pro, so files can be uploaded. */
  uploadFiles: boolean;
  /** At most this many files go with one question. */
  maxFiles: number;
}

export function buildAskShare(
  selected: readonly string[],
  candidates: ReadonlyMap<string, AskCandidate>,
  options: AskShareOptions,
): AskShare {
  const picked = selected
    .map((id) => candidates.get(id))
    .filter((c): c is AskCandidate => Boolean(c?.certifiable))
    .sort((a, b) => a.timestamp - b.timestamp);
  const share: AskShare = { excerpts: [], files: [], shortened: [], excerptOnly: [] };
  for (const c of picked) {
    if (c.text) {
      // Exactly the three fields the request carries.
      if (c.shortened) share.shortened.push(share.excerpts.length);
      share.excerpts.push({
        messageId: c.messageId,
        speaker: c.speaker,
        sentAt: new Date(c.timestamp).toISOString(),
        text: c.text,
      });
    }
    if (!c.attachment) continue;
    let reason: AskExcerptOnlyReason | null = null;
    if (c.fileExcluded) reason = c.fileExcluded;
    else if (!c.file) reason = 'unavailable';
    else if (!options.uploadFiles) reason = 'needs_pro';
    else if (share.files.length >= options.maxFiles) reason = 'over_limit';
    if (reason === null) {
      share.files.push({ messageId: c.messageId, envelope: c.attachment, sender: c.speaker, timestamp: c.timestamp });
    } else if (c.text) {
      share.excerptOnly.push({ messageId: c.messageId, name: c.attachment.name || c.attachment.kind, reason });
    }
  }
  return share;
}

/**
 * True when nothing of the selection can go without Mr OneHook Pro: no excerpt at all (the match does not
 * allow its history) and files only Pro can upload. "Ask" then opens the Pro screen instead.
 */
export function askNeedsPro(totals: Pick<AskSelectionTotals, 'excerpts' | 'uploads'>, isPro: boolean): boolean {
  return !isPro && totals.excerpts === 0 && totals.uploads > 0;
}

/**
 * What the confirmation says about the attachments that go as their excerpt only: one line per reason,
 * in a fixed order. `needs_pro` is the line the "Get Mr OneHook Pro" action goes with.
 */
export function askExcerptOnlyNotes(
  share: Pick<AskShare, 'excerptOnly'>,
  maxFiles: number,
): Array<{ reason: AskExcerptOnlyReason; text: string }> {
  const byReason = new Map<AskExcerptOnlyReason, string[]>();
  for (const item of share.excerptOnly) {
    byReason.set(item.reason, [...(byReason.get(item.reason) ?? []), item.name]);
  }
  const list = (names: string[]) => names.join(', ');
  const its = (names: string[]) => (names.length === 1 ? 'its description' : 'their descriptions');
  const notes: Array<{ reason: AskExcerptOnlyReason; text: string }> = [];
  const add = (reason: AskExcerptOnlyReason, text: (names: string[]) => string) => {
    const names = byReason.get(reason);
    if (names) notes.push({ reason, text: text(names) });
  };
  add('needs_pro', (names) =>
    `${list(names)} ${names.length === 1 ? 'is' : 'are'} shared as ${its(names)} only (type, name and caption). Sharing the files themselves needs Mr OneHook Pro.`);
  add('unavailable', (names) =>
    `${list(names)} ${names.length === 1 ? 'is' : 'are'} shared as ${its(names)} only (type, name and caption), not the files themselves.`);
  add('too_large', (names) =>
    `${list(names)} ${names.length === 1 ? 'is' : 'are'} over 5 MB, so ${names.length === 1 ? 'it is' : 'they are'} shared as ${its(names)} only.`);
  add('unsupported_type', (names) =>
    `Mr OneHook can’t read the type of ${list(names)}, so ${names.length === 1 ? 'it is' : 'they are'} shared as ${its(names)} only.`);
  add('over_limit', (names) =>
    `Only ${maxFiles} files can go with one question, so ${list(names)} ${names.length === 1 ? 'is' : 'are'} shared as ${its(names)} only.`);
  return notes;
}

/** "2 messages and 1 file" (empty when nothing). */
export function askCountPhrase(messages: number, files: number): string {
  const parts: string[] = [];
  if (messages > 0) parts.push(`${messages} message${messages === 1 ? '' : 's'}`);
  if (files > 0) parts.push(`${files} file${files === 1 ? '' : 's'}`);
  return parts.join(' and ');
}

// A file and its description come from one selected bubble. Description-only
// attachments still count as text when the file itself cannot be shared.
export function askConfirmSubject(share: Pick<AskShare, 'excerpts' | 'files'>): string {
  const fileIds = new Set(share.files.map((file) => file.messageId));
  const messages = share.excerpts.filter((excerpt) => !fileIds.has(excerpt.messageId)).length;
  const files = share.files.length;
  if (messages + files === 1) return files ? 'this file' : 'this message';
  return `these ${askCountPhrase(messages, files)}`;
}

export function askConfirmTitle(share: Pick<AskShare, 'excerpts' | 'files'>): string {
  return `Ask Mr OneHook about ${askConfirmSubject(share)}?`;
}

/** The share with only the member's own messages and files (the partner restricts Mr OneHook). */
export function ownMessagesOnly(share: AskShare): AskShare {
  const keep = share.excerpts.map((e, i) => ({ e, i })).filter(({ e }) => e.speaker === 'self');
  const kept = new Set(keep.map(({ e }) => e.messageId));
  return {
    excerpts: keep.map(({ e }) => e),
    shortened: keep.filter(({ i }) => share.shortened.includes(i)).map((_, j) => j),
    files: share.files.filter((f) => f.sender === 'self'),
    excerptOnly: share.excerptOnly.filter((x) => kept.has(x.messageId)),
  };
}

/** True when nothing of the share is left to send. */
export function isEmptyShare(share: Pick<AskShare, 'excerpts' | 'files'>): boolean {
  return share.excerpts.length === 0 && share.files.length === 0;
}

/** The messages of `share.excerpts` as Chat certifies them, oldest first. */
export function askCertifiable(
  share: Pick<AskShare, 'excerpts'>,
  candidates: ReadonlyMap<string, AskCandidate>,
): CertifiableMessage[] {
  return share.excerpts
    .map((e) => candidates.get(e.messageId)?.certifiable)
    .filter((c): c is CertifiableMessage => Boolean(c));
}

/**
 * Certifies the confirmed messages for Mr OneHook (`purpose: "mr_onehook"`). At most 30 messages are
 * selectable, so this is one certificate; `dropped` are messages Chat could not verify.
 *
 * @throws {CertifyError} (RESTRICTED_BY_PARTNER when the partner restricts Mr OneHook, and the rest).
 */
export async function certifyForMrOneHook(
  matchId: string,
  messages: readonly CertifiableMessage[],
  deps: CertifyDeps = {},
): Promise<{ certificates: string[]; dropped: string[] }> {
  const result = await certifyMessages(matchId, CertificatePurpose.MR_ONEHOOK, messages, deps);
  return { certificates: result.certificates.map((c) => c.certificate), dropped: result.dropped };
}

// ─────────────────────────────────────────────────────────────────────────────
// Matches whose message history Mr OneHook may not use
// ─────────────────────────────────────────────────────────────────────────────
//
// The server decides per match (`contextPolicy.messageHistoryAllowed`, read service-to-service) and
// the browser cannot read it ahead of a request. A 403 `MESSAGE_CONTEXT_NOT_ALLOWED` for a match is
// remembered here (in memory, for this page) so message selection is no longer offered for it.

const historyDenied = new Set<string>();
const listeners = new Set<() => void>();

export function noteMessageHistoryNotAllowed(matchId: string | undefined): void {
  if (!matchId || historyDenied.has(matchId)) return;
  historyDenied.add(matchId);
  listeners.forEach((l) => l());
}

export function isMessageHistoryNotAllowed(matchId: string): boolean {
  return historyDenied.has(matchId);
}

/** Tests only. */
export function resetMessageHistoryPolicy(): void {
  historyDenied.clear();
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True once the server refused this match's history (re-renders when it is learned). */
export function useMessageHistoryNotAllowed(matchId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => historyDenied.has(matchId),
    () => false,
  );
}
