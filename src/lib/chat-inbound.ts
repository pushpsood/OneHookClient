/**
 * Opening a received chat message: decrypt, verify its franking commitment, and build the message the
 * chat holds (`ChatMessageView`). Shared by the history load, the live subscription and the report
 * evidence window (hooks/use-api.ts), so all three keep exactly the same bytes.
 *
 * Message franking (OneHookBackend/docs/message-franking.md §5): the commitment is recomputed from the
 * decrypted BYTES, the message's real `senderId` and the `matchId`. On a match the message keeps those
 * bytes and its franking key (`franking`) and is `verifiable`; otherwise it displays normally and can't
 * be verified. The web app keeps decrypted messages only in memory (there is no message store on
 * disk), so `franking` lives next to the decrypted text in the same in-memory message.
 *
 * Byte preservation: `franking.plaintext` is the array `openV2` returned, never re-encoded from the
 * display string. The display string is decoded separately (`TextDecoder`, which drops a leading BOM
 * from what is shown, as before).
 */
import type { OpenedV2 } from './chat-wire-v2';
import { isUndecryptableMessageError } from './chat-wire-v2';
import { verifyCommitment, type FrankingMaterial } from './message-franking';
import type { ChatMessageExtended } from '../api/chat';
import type { ChatMessageView } from '../types';

/** Opens a v2 envelope to its exact bytes and content key (`ChatEncryptionManager.openMessage`). */
export type MessageOpener = (ciphertext: string) => Promise<OpenedV2>;

export interface InboundOpenResult {
  /** The display text ('' when undecryptable, `[Unable to decrypt]` on any other failure). */
  text: string;
  /** The envelope was intact but not sealed to any key this device holds (history recovery can fix it). */
  undecryptable: boolean;
  /** Present only when the commitment verified: the exact bytes and the franking key. */
  franking?: FrankingMaterial;
}

export const UNABLE_TO_DECRYPT_TEXT = '[Unable to decrypt]';

/**
 * Decrypts one received message and verifies its commitment. Never throws: a failure to open is the
 * same `[Unable to decrypt]` / undecryptable result the chat always showed, and a failure to verify
 * only leaves the message unverifiable.
 */
export async function openInboundMessage(
  open: MessageOpener | null,
  message: { matchId: string; senderId: string; ciphertext: string; commitment?: string | null }
): Promise<InboundOpenResult> {
  if (!open) return { text: UNABLE_TO_DECRYPT_TEXT, undecryptable: false };
  let opened: OpenedV2;
  try {
    opened = await open(message.ciphertext);
  } catch (err) {
    // Only "no key on this device" is recoverable; everything else stays a plain error.
    if (isUndecryptableMessageError(err)) return { text: '', undecryptable: true };
    return { text: UNABLE_TO_DECRYPT_TEXT, undecryptable: false };
  }
  const text = new TextDecoder().decode(opened.plaintext);
  let franking: FrankingMaterial | null = null;
  try {
    franking = await verifyCommitment({
      contentKey: opened.contentKey,
      matchId: message.matchId,
      senderId: message.senderId,
      plaintext: opened.plaintext,
      commitment: message.commitment,
    });
  } catch {
    franking = null;
  }
  return franking ? { text, undecryptable: false, franking } : { text, undecryptable: false };
}

/**
 * The chat's message for a received (or reloaded) server message: the display text in `ciphertext`
 * (the chat's long-standing convention), `'me'` for this user's own messages, and the franking result.
 */
export function inboundMessageView(
  message: ChatMessageExtended,
  opened: InboundOpenResult,
  myId: string | undefined
): ChatMessageView {
  const isMe = message.senderId === myId;
  const view = {
    messageId: message.messageId,
    matchId: message.matchId,
    senderId: isMe ? 'me' : message.senderId,
    ciphertext: opened.text,
    undecryptable: opened.undecryptable,
    verifiable: Boolean(opened.franking),
    timestamp: message.timestamp,
    status: message.status,
    deliveredAt: message.deliveredAt ?? undefined,
    readAt: message.readAt ?? undefined,
    contentType: message.contentType ?? undefined,
    replyToMessageId: message.replyToMessageId ?? undefined,
    replyToTimestamp: message.replyToTimestamp ?? undefined,
    reactions: message.reactions ?? undefined,
  } as ChatMessageView;
  if (opened.franking) view.franking = opened.franking;
  return view;
}
