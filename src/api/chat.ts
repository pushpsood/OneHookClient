import { delivery } from './delivery';
import { graphRequest } from '../lib/request-recovery';
import { generateClient, type GraphQLSubscription } from 'aws-amplify/api';
import type {
  CertifyMessagesRequest,
  CertifyMessagesResponse,
  MediaKind,
  Platform,
} from 'onehook-api-client';
import { callSdk, sdkClient } from './sdk-client';
import { hasGraphQLErrors, toGraphQLError } from './graphql-error';
import { reportIfConversationClosed, reportIfSessionEnded } from '../lib/chat-refusals';
import type {
  Message as ChatMessage,
  MessageReceipt,
  DeletedMessage,
  MessageReaction,
  TypingIndicator,
  ScreenshotEvent,
  StarredMessage,
  PresenceUpdate as GeneratedPresenceUpdate,
  MessageContentType as GeneratedMessageContentType,
  PresenceState as GeneratedPresenceState,
  Subscription,
} from 'onehook-api-client/graphql';

export type { ChatMessage, MessageReceipt, DeletedMessage, MessageReaction, TypingIndicator, ScreenshotEvent };

// ─────────────────────────────────────────────────────────────────────────────
// Chat types: the backend's generated GraphQL types (onehook-api-client/graphql). The two enums are
// re-expressed as their string values, so code keeps writing 'TEXT' / 'ONLINE'; a generated value is
// still assignable to them, and a value the schema drops stops compiling.
// ─────────────────────────────────────────────────────────────────────────────

/** The GraphQL `MessageContentType` values. */
export type MessageContentType = `${GeneratedMessageContentType}`;

/** The GraphQL `PresenceState` values. */
export type PresenceState = `${GeneratedPresenceState}`;

/**
 * A chat message. `reactions` is the AWSJSON scalar, delivered as a JSON string the client parses into
 * a map of `reactorUserId -> reaction ciphertext`; each value is E2E-encrypted exactly like a body.
 */
export interface ChatMessageExtended extends Omit<ChatMessage, 'contentType'> {
  contentType?: MessageContentType | null;
}

/** Ephemeral presence signal (`updatePresence` / `onPresenceUpdate`). `lastActiveAt` is "last seen". */
export interface PresenceUpdate extends Omit<GeneratedPresenceUpdate, 'state'> {
  state: PresenceState;
}

/** Private caller-scoped star record (`getStarredMessages` / `setMessageStarred`). */
export type StarredMessageRecord = StarredMessage;

/** Optional fields for {@link ChatMessagingApi.sendMessage}. */
export interface SendMessageOptions {
  /** Message kind; defaults to TEXT server-side. Voice/sticker/GIF/image/file ride the media path. */
  contentType?: MessageContentType;
  /** messageId of the message being quoted, when this is a reply. */
  replyToMessageId?: string;
  /** Sort-key timestamp of the quoted message, so the client can locate it. */
  replyToTimestamp?: number;
  /** When > 0, a disappearing message: server TTL becomes now + expireSeconds. */
  expireSeconds?: number;
}

/**
 * Chat service client.
 *
 * Design philosophy (see OneHookBackend/packages/chat):
 *  - Real-time messaging is served by AWS AppSync GraphQL over WebSocket (NOT
 *    REST). History is read ONLY via the `getMessages` query. Delivery/read
 *    receipts and message deletion are available to ALL tiers (including the free
 *    MUST tier).
 *  - Messages carry only `ciphertext`; the server never sees plaintext (E2EE).
 *  - REST (via the generated SDK) is used only for multi-device key management and
 *    bulk match-message deletion:
 *      POST   /chat/devices                     -> register/refresh this device
 *      GET    /chat/devices                     -> own device registry
 *      DELETE /chat/devices/{deviceId}          -> revoke a device
 *      GET    /chat/registry/{userId}?matchId=  -> a peer's device registry
 *      DELETE /chat/match/{matchId}             -> hard-delete a match's messages
 *      POST   /chat/messages/certify            -> message certificates (message franking)
 *  - Every message carries a franking `commitment` (sent with `sendMessage`, returned on every
 *    Message selection), see lib/message-franking.ts.
 */

// ─────────────────────────────────────────────────────────────────────────────
// GraphQL documents (AppSync schema: OneHookBackend/packages/api-models/model/schema.graphql)
// ─────────────────────────────────────────────────────────────────────────────

const GET_MESSAGES = /* GraphQL */ `
  query GetMessages($matchId: ID!, $after: AWSTimestamp) {
    getMessages(matchId: $matchId, after: $after) {
      messageId
      matchId
      senderId
      ciphertext
      commitment
      timestamp
      status
      deliveredAt
      readAt
      contentType
      replyToMessageId
      replyToTimestamp
      reactions
    }
  }
`;

const SEND_MESSAGE = /* GraphQL */ `
  mutation SendMessage(
    $matchId: ID!
    $senderId: String!
    $ciphertext: String!
    $commitment: String!
    $contentType: MessageContentType
    $replyToMessageId: ID
    $replyToTimestamp: AWSTimestamp
    $expireSeconds: Int
  ) {
    sendMessage(
      matchId: $matchId
      senderId: $senderId
      ciphertext: $ciphertext
      commitment: $commitment
      contentType: $contentType
      replyToMessageId: $replyToMessageId
      replyToTimestamp: $replyToTimestamp
      expireSeconds: $expireSeconds
    ) {
      messageId
      matchId
      senderId
      ciphertext
      commitment
      timestamp
      status
      contentType
      replyToMessageId
      replyToTimestamp
      reactions
    }
  }
`;

// Receipts: AppSync routes onMessageStatusUpdate(matchId) by the mutation RESPONSE's `matchId`, and a
// subscriber gets only the fields the mutation selected, so both mutations select every MessageReceipt
// field. Without `matchId` here no receipt reaches the sender live (OneHookBackend schema.graphql).
const MARK_AS_DELIVERED = /* GraphQL */ `
  mutation MarkAsDelivered($matchId: ID!, $timestamp: AWSTimestamp!, $messageId: ID!, $userId: String!) {
    markAsDelivered(matchId: $matchId, timestamp: $timestamp, messageId: $messageId, userId: $userId) { wake matchId
      messageId
      status
      timestamp
    }
  }
`;

const MARK_AS_READ = /* GraphQL */ `
  mutation MarkAsRead($matchId: ID!, $timestamp: AWSTimestamp!, $messageId: ID!, $userId: String!) {
    markAsRead(matchId: $matchId, timestamp: $timestamp, messageId: $messageId, userId: $userId) { wake matchId
      messageId
      status
      timestamp
    }
  }
`;

const DELETE_MESSAGE = /* GraphQL */ `
  mutation DeleteMessage($matchId: ID!, $timestamp: AWSTimestamp!) {
    deleteMessage(matchId: $matchId, timestamp: $timestamp) { wake matchId
      messageId
      timestamp
    }
  }
`;

const ON_NEW_MESSAGE = /* GraphQL */ `
  subscription OnNewMessage($matchId: ID!) {
    onNewMessage(matchId: $matchId) {
      messageId
      timestamp
    }
  }
`;

// Reactions (all tiers), fanned out via onMessageReaction.
const REACT_TO_MESSAGE = /* GraphQL */ `
  mutation ReactToMessage(
    $matchId: ID!
    $timestamp: AWSTimestamp!
    $messageId: ID!
    $userId: String!
    $reaction: String
  ) {
    reactToMessage(
      matchId: $matchId
      timestamp: $timestamp
      messageId: $messageId
      userId: $userId
      reaction: $reaction
    ) { wake matchId
      messageId
      timestamp
      userId
      reaction
    }
  }
`;

const ON_MESSAGE_REACTION = /* GraphQL */ `
  subscription OnMessageReaction($matchId: ID!) {
    onMessageReaction(matchId: $matchId) { wake }
  }
`;

// Ephemeral conversation signals (nothing is persisted server-side).
const SEND_TYPING_INDICATOR = /* GraphQL */ `
  mutation SendTypingIndicator($matchId: ID!, $userId: String!, $isTyping: Boolean!) {
    sendTypingIndicator(matchId: $matchId, userId: $userId, isTyping: $isTyping) { wake matchId
      userId
      isTyping
      timestamp
    }
  }
`;

const ON_TYPING_INDICATOR = /* GraphQL */ `
  subscription OnTypingIndicator($matchId: ID!) {
    onTypingIndicator(matchId: $matchId) { wake }
  }
`;

const UPDATE_PRESENCE = /* GraphQL */ `
  mutation UpdatePresence($matchId: ID!, $userId: String!, $state: PresenceState!) {
    updatePresence(matchId: $matchId, userId: $userId, state: $state) { wake matchId
      userId
      state
      lastActiveAt
    }
  }
`;

const ON_PRESENCE_UPDATE = /* GraphQL */ `
  subscription OnPresenceUpdate($matchId: ID!) {
    onPresenceUpdate(matchId: $matchId) { wake }
  }
`;

const NOTIFY_SCREENSHOT = /* GraphQL */ `
  mutation NotifyScreenshot($matchId: ID!, $userId: String!) {
    notifyScreenshot(matchId: $matchId, userId: $userId) { wake matchId
      userId
      timestamp
    }
  }
`;

const ON_SCREENSHOT_TAKEN = /* GraphQL */ `
  subscription OnScreenshotTaken($matchId: ID!) {
    onScreenshotTaken(matchId: $matchId) { wake }
  }
`;

const ON_MESSAGE_STATUS_UPDATE = /* GraphQL */ `
  subscription OnMessageStatusUpdate($matchId: ID!) {
    onMessageStatusUpdate(matchId: $matchId) { wake }
  }
`;

const ON_MESSAGE_DELETED = /* GraphQL */ `
  subscription OnMessageDeleted($matchId: ID!) {
    onMessageDeleted(matchId: $matchId) { wake }
  }
`;

const GET_STARRED_MESSAGES = /* GraphQL */ `
  query GetStarredMessages($matchId: ID!) {
    getStarredMessages(matchId: $matchId) {
      matchId
      messageId
      starredAt
    }
  }
`;

const SET_MESSAGE_STARRED = /* GraphQL */ `
  mutation SetMessageStarred($matchId: ID!, $messageId: ID!, $starred: Boolean!) {
    setMessageStarred(matchId: $matchId, messageId: $messageId, starred: $starred) {
      matchId
      messageId
      starredAt
    }
  }
`;

let _client: ReturnType<typeof generateClient> | null = null;
function client() {
  if (!_client) {
    _client = generateClient();
  }
  return _client;
}

/**
 * The shared AppSync client. Exported so sibling modules (history-key recovery) issue their
 * operations over the same configured, Cognito-authorized connection instead of standing up a
 * second one.
 */
export function appSyncClient() {
  return client();
}

/** A field of the generated GraphQL `Subscription` type. */
export type SubscriptionField = Exclude<keyof Subscription, '__typename'>;

/**
 * Subscribes to one field of the generated `Subscription` type and calls `onValue` with each non-null
 * value. The payload type comes from the schema, so a renamed or reshaped subscription stops compiling
 * here. Returns an unsubscribe function.
 */
export function subscribeToField<F extends SubscriptionField>(
  query: string,
  variables: Record<string, unknown>,
  field: F,
  onValue: (value: NonNullable<Subscription[F]>) => void,
  logTag: string
): () => void {
  const listener = delivery(field, variables, graphql, onValue, err => {
    if (!reportIfSessionEnded(err)) console.error('Delivery refused');
  });
  const sub = appSyncClient()
    .graphql<GraphQLSubscription<Subscription>>({ query, variables })
    .subscribe({
      next: ({ data }) => {
        const value = data?.[field];
        listener.next(value);
      },
      error: (err) => {
        // A conversation that is over refuses its subscriptions (CONVERSATION_ERASED): say so app-wide.
        const matchId = typeof variables.matchId === 'string' ? variables.matchId : undefined;
        if (reportIfConversationClosed(matchId, err)) return;
        // This sign-in ended (signed out or removed from another device): the app signs out.
        if (reportIfSessionEnded(err)) return;
        console.error(`[${logTag}] ${String(field)} subscription error`, err);
      },
    });
  return () => { listener.close(); sub.unsubscribe(); };
}

export async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const matchId = typeof variables.matchId === 'string' ? variables.matchId : undefined;
  // A conversation that is over (errorInfo.reason CONVERSATION_ERASED) is reported app-wide.
  const failed = (error: Error): Error => {
    if (!reportIfConversationClosed(matchId, error)) reportIfSessionEnded(error);
    return error;
  };
  let res: unknown;
  try {
    res = await graphRequest(query, async () => client().graphql({ query, variables }));
  } catch (raw) {
    // Amplify rejects with a plain `{ data, errors }` object, not an Error. Converting here means every
    // caller can rely on `instanceof Error` and on the server's own message.
    throw failed(toGraphQLError(raw, 'The chat service could not be reached.'));
  }
  // A 200 response can still carry resolver errors alongside partial data; that is a failure.
  if (hasGraphQLErrors(res)) {
    throw failed(toGraphQLError(res, 'The chat service rejected the request.'));
  }
  return (res as { data: T }).data;
}

/**
 * AppSync GraphQL messaging API. Message bodies are encrypted on the device before they are sent
 * (see lib/chat-encryption.ts), so every value crossing this boundary is ciphertext.
 */
export const ChatMessagingApi = {
  getMessages: async (matchId: string, after?: number): Promise<ChatMessageExtended[]> => {
    const data = await graphql<{ getMessages: (ChatMessageExtended | null)[] | null }>(GET_MESSAGES, {
      matchId,
      after,
    });
    return (data.getMessages ?? []).filter((m): m is ChatMessageExtended => m != null);
  },

  /**
   * Sends one sealed message. `commitment` is its franking commitment (43 base64url characters, from
   * `ChatEncryptionManager.sealMessage`); the resolver rejects a message without one (`BadRequest`).
   */
  sendMessage: async (
    matchId: string,
    senderId: string,
    ciphertext: string,
    commitment: string,
    options: SendMessageOptions = {}
  ): Promise<ChatMessageExtended> => {
    const data = await graphql<{ sendMessage: ChatMessageExtended }>(SEND_MESSAGE, {
      matchId,
      senderId,
      ciphertext,
      commitment,
      contentType: options.contentType ?? null,
      replyToMessageId: options.replyToMessageId ?? null,
      replyToTimestamp: options.replyToTimestamp ?? null,
      expireSeconds: options.expireSeconds ?? null,
    });
    return data.sendMessage;
  },

  /**
   * React to a message, or clear the caller's reaction by passing `reaction: null`. Available to all
   * tiers. `reaction` must be the reaction ciphertext (encrypt the emoji exactly like a message body).
   */
  reactToMessage: async (
    matchId: string,
    timestamp: number,
    messageId: string,
    userId: string,
    reaction: string | null
  ): Promise<MessageReaction | null> => {
    const data = await graphql<{ reactToMessage: MessageReaction }>(REACT_TO_MESSAGE, {
      matchId,
      timestamp,
      messageId,
      userId,
      reaction,
    });
    return data.reactToMessage;
  },

  /** Announce this user's typing state. Ephemeral — nothing is stored. */
  sendTypingIndicator: async (
    matchId: string,
    userId: string,
    isTyping: boolean
  ): Promise<void> => {
    await graphql<{ sendTypingIndicator: TypingIndicator }>(SEND_TYPING_INDICATOR, {
      matchId,
      userId,
      isTyping,
    });
  },

  /**
   * Announce this user's presence in the conversation. Ephemeral. The caller decides whether to
   * publish at all based on the user's `lastSeenVisibility` setting — a user hiding last-seen simply
   * does not call this.
   */
  updatePresence: async (
    matchId: string,
    userId: string,
    state: PresenceState
  ): Promise<void> => {
    await graphql<{ updatePresence: PresenceUpdate }>(UPDATE_PRESENCE, { matchId, userId, state });
  },

  /** Tell the peer that this user took a screenshot (detection is an OS-level client capability). */
  notifyScreenshot: async (matchId: string, userId: string): Promise<void> => {
    await graphql<{ notifyScreenshot: ScreenshotEvent }>(NOTIFY_SCREENSHOT, { matchId, userId });
  },

  /** Available to all tiers (including MUST). */
  markAsDelivered: async (
    matchId: string,
    timestamp: number,
    messageId: string,
    userId: string
  ): Promise<MessageReceipt | null> => {
    const data = await graphql<{ markAsDelivered: MessageReceipt }>(MARK_AS_DELIVERED, {
      matchId,
      timestamp,
      messageId,
      userId,
    });
    return data.markAsDelivered;
  },

  /** Available to all tiers (including MUST). */
  markAsRead: async (
    matchId: string,
    timestamp: number,
    messageId: string,
    userId: string
  ): Promise<MessageReceipt | null> => {
    const data = await graphql<{ markAsRead: MessageReceipt }>(MARK_AS_READ, {
      matchId,
      timestamp,
      messageId,
      userId,
    });
    return data.markAsRead;
  },

  /** All tiers — deletes a single message for everyone. */
  deleteMessage: async (matchId: string, timestamp: number): Promise<DeletedMessage | null> => {
    const data = await graphql<{ deleteMessage: DeletedMessage }>(DELETE_MESSAGE, {
      matchId,
      timestamp,
    });
    return data.deleteMessage;
  },

  /** Reads the caller's privately starred message ids for `matchId`. */
  getStarredMessages: async (matchId: string): Promise<StarredMessageRecord[]> => {
    const data = await graphql<{ getStarredMessages: StarredMessageRecord[] | null }>(GET_STARRED_MESSAGES, {
      matchId,
    });
    return data.getStarredMessages ?? [];
  },

  /** Stars or unstars one message for the caller only (never visible to peer). */
  setMessageStarred: async (
    matchId: string,
    messageId: string,
    starred: boolean
  ): Promise<StarredMessageRecord | null> => {
    const data = await graphql<{ setMessageStarred: StarredMessageRecord | null }>(SET_MESSAGE_STARRED, {
      matchId,
      messageId,
      starred,
    });
    return data.setMessageStarred;
  },

  /** Subscribe to new messages for a match. Returns an unsubscribe function. */
  subscribeToNewMessages: (matchId: string, onMessage: (m: ChatMessageExtended) => void): (() => void) => {
    let active = true;
    const stop = subscribeToField(ON_NEW_MESSAGE, { matchId }, 'onNewMessage', hint => {
      const { messageId, timestamp } = hint;
      if (!messageId || !Number.isSafeInteger(timestamp) || timestamp <= 0) return;
      void ChatMessagingApi.getMessages(matchId, timestamp - 1).then(rows => {
        const current = rows.find(m => m.matchId === matchId && m.messageId === messageId && m.timestamp === timestamp);
        if (active && current) onMessage(current);
      }).catch(() => { /* graphql reports invalid sessions. History catches up on reconnect. */ });
    }, 'chat');
    return () => { active = false; stop(); };
  },

  /** Subscribe to delivery/read receipt updates. Returns an unsubscribe function. */
  subscribeToStatusUpdates: (
    matchId: string,
    onUpdate: (r: MessageReceipt) => void
  ): (() => void) => {
    return subscribeToField(ON_MESSAGE_STATUS_UPDATE, { matchId }, 'onMessageStatusUpdate', onUpdate, 'chat');
  },

  /** Subscribe to message deletions. Returns an unsubscribe function. */
  subscribeToDeletions: (
    matchId: string,
    onDelete: (d: DeletedMessage) => void
  ): (() => void) => {
    return subscribeToField(ON_MESSAGE_DELETED, { matchId }, 'onMessageDeleted', onDelete, 'chat');
  },

  /** Subscribe to message reactions for a match. Returns an unsubscribe function. */
  subscribeToReactions: (
    matchId: string,
    onReaction: (r: MessageReaction) => void
  ): (() => void) => {
    return subscribeToField(ON_MESSAGE_REACTION, { matchId }, 'onMessageReaction', onReaction, 'chat');
  },

  /** Subscribe to the peer's typing indicator. Returns an unsubscribe function. */
  subscribeToTyping: (
    matchId: string,
    onTyping: (t: TypingIndicator) => void
  ): (() => void) => {
    return subscribeToField(ON_TYPING_INDICATOR, { matchId }, 'onTypingIndicator', onTyping, 'chat');
  },

  /** Subscribe to the peer's presence (online/offline + last-seen). Returns an unsubscribe function. */
  subscribeToPresence: (
    matchId: string,
    onPresence: (p: PresenceUpdate) => void
  ): (() => void) => {
    return subscribeToField(ON_PRESENCE_UPDATE, { matchId }, 'onPresenceUpdate', onPresence, 'chat');
  },

  /** Subscribe to screenshot notifications from the peer. Returns an unsubscribe function. */
  subscribeToScreenshots: (
    matchId: string,
    onScreenshot: (s: ScreenshotEvent) => void
  ): (() => void) => {
    return subscribeToField(ON_SCREENSHOT_TAKEN, { matchId }, 'onScreenshotTaken', onScreenshot, 'chat');
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Multi-device registry (wire v2)
//
// Device registry, history-key lifecycle and attachment URLs, all through the generated SDK (Chat
// operations in chat.smithy). No plaintext ever crosses this boundary; only public device/history keys
// and ciphertext envelopes do.
// ─────────────────────────────────────────────────────────────────────────────

export interface DeviceRecord {
  deviceId: string;
  /** Base64 SPKI (P-256 ECDH) public key of the device. */
  publicKey: string;
  platform: string;
  displayName?: string;
  maxEnvelopeVersion: number;
  createdAt?: number;
  lastSeenAt?: number;
  revoked?: boolean;
}

export interface AccountHistoryKey {
  keyId: string;
  /** Base64 SPKI (P-256 ECDH) public key of the account-history key. */
  publicKey: string;
}

export interface DeviceRegistry {
  devices: DeviceRecord[];
  accountHistoryKey?: AccountHistoryKey;
}

export interface RegisterDeviceRequest {
  deviceId: string;
  publicKey: string;
  platform: string;
  displayName?: string;
  maxEnvelopeVersion: number;
}

export interface RegisterDeviceResponse {
  device: DeviceRecord;
  /**
   * The account's history PUBLIC key, if an epoch exists. Present so a new device can wrap NEW messages
   * to history immediately; it grants no ability to READ history, which depends on the epoch's wraps.
   */
  accountHistoryKey?: AccountHistoryKey;
}

/**
 * A record on an epoch (OneHookBackend docs/history-restore-plan.md §11). `DEVICE` carries the key
 * encrypted to one device; the others are markers with no key: `ESCROW` (iCloud Keychain backup),
 * `PASSKEY_BLOB` (that passkey holds the key) and `PASSKEY_SIGNIN_ONLY` (that passkey can't hold it).
 */
export type WrapMethod = 'ESCROW' | 'DEVICE' | 'PASSKEY_BLOB' | 'PASSKEY_SIGNIN_ONLY';

/** One epoch of the account history key. Only the PUBLIC half is ever published. */
export interface HistoryEpochRecord {
  epoch: number;
  keyId: string;
  publicKey: string;
  createdAt: number;
  /**
   * Present only on epochs created by a reset. Messages older than this cannot be read on this
   * account, and the client renders a single marker rather than a wall of locked bubbles. Never a
   * licence to delete shared ciphertext.
   */
  horizonAt?: number;
}

/**
 * One encrypted copy of an epoch's history PRIVATE key.
 *
 * `wrappedKey` is absent for `ESCROW`, which is a marker: the material lives in iCloud Keychain or
 * Android Block Store, not on the server.
 */
export interface AhkWrapRecord {
  epoch: number;
  method: WrapMethod;
  wrapId: string;
  wrappedKey?: string;
  createdAt: number;
}

export interface HistoryState {
  epochs: HistoryEpochRecord[];
  activeEpoch?: number;
  wraps?: AhkWrapRecord[];
}

export interface EstablishEpochRequest {
  epoch: number;
  /** The epoch the caller believes is active; 0 when the account has none yet. */
  expectedEpoch: number;
  keyId: string;
  publicKey: string;
  /** Required when replacing an existing epoch, rejected on the first one. */
  horizonAt?: number;
  wraps: Array<{ method: WrapMethod; wrapId: string; wrappedKey?: string }>;
}

export interface EstablishEpochResponse {
  established: boolean;
  epochs?: HistoryEpochRecord[];
}

export interface PutWrapRequest {
  epoch: number;
  method: WrapMethod;
  wrapId: string;
  wrappedKey?: string;
}

/**
 * The two attachment media endpoints (see OneHookBackend/docs/chat-attachments.md). Only the
 * presigned URL and object key cross this boundary — the content key lives exclusively inside the
 * E2EE message envelope and never touches these calls.
 */
export interface MediaUploadUrlResponse {
  /** S3 key the server assigned, always "<matchId>/<uuid>". Goes into the attachment envelope. */
  objectKey: string;
  /** Presigned PUT URL, signed for EXACTLY `contentLength` bytes. */
  uploadUrl: string;
  expiresInSeconds: number;
}

export interface MediaDownloadUrlResponse {
  downloadUrl: string;
  expiresInSeconds: number;
}

/**
 * The SDK output without its `$metadata`, typed as the app's shape. The app types mirror the Smithy
 * shapes (chat.smithy); the SDK marks required members `| undefined`, which the server never omits.
 */
function body<T>(out: object): T {
  const { $metadata: _metadata, ...rest } = out as { $metadata?: unknown };
  return rest as T;
}

/**
 * A Chat REST call (callSdk). For a call about `matchId`, a refusal saying the conversation is over
 * (`CONVERSATION_ERASED` / `CONVERSATION_ENDED`) is reported app-wide (lib/chat-refusals.ts).
 * `DEVICE_REVOKED` is reported for every Chat route by the SDK client itself (sdk-client.ts).
 */
async function chatRest<T>(call: () => Promise<T>, options: { matchId?: string } = {}): Promise<T> {
  try {
    return await callSdk(call);
  } catch (err) {
    reportIfConversationClosed(options.matchId, err);
    throw err;
  }
}

/**
 * E2EE device registry + match management, served over REST.
 *
 * Wire v1's pre-key endpoints (`POST /chat/prekeys`, `POST /chat/prekeys/{userId}`) were removed along
 * with v1 itself: the device registry below is now the sole key-distribution mechanism. Reading a
 * peer's registry is also what initializes a conversation server-side, a responsibility that used to
 * belong to claiming a pre-key bundle.
 */
export const ChatApi = {
  /** Hard-delete all messages for a match (paid tiers, e.g. on unmatch). */
  deleteMatchMessages: (matchId: string) => chatRest(() => sdkClient.deleteMatchMessages({ matchId }), { matchId }),

  /**
   * `POST /chat/messages/certify` (CertifyMessages): reveals up to 50 verifiable messages (plaintext +
   * franking key) so the Chat service can check them against their stored commitments and sign a
   * message certificate (OneHookBackend/docs/message-franking.md §6). Call it through
   * lib/message-certify.ts, which chunks, drops a `PROOF_INVALID` proof and maps the errors. The
   * request carries plaintext: never log it.
   */
  certifyMessages: (request: CertifyMessagesRequest): Promise<CertifyMessagesResponse> =>
    chatRest(async () => body<CertifyMessagesResponse>(await sdkClient.certifyMessages(request))),

  // --- Attachment media (E2EE) ---

  /**
   * Request a presigned PUT URL for an encrypted attachment. `contentLength` MUST be the ciphertext
   * length (plaintext + GCM tag): the URL is signed for exactly that many bytes, so the PUT that
   * follows has to upload precisely this ciphertext.
   */
  getMediaUploadUrl: (
    matchId: string,
    contentLength: number,
    kind: string
  ): Promise<MediaUploadUrlResponse> =>
    chatRest(
      async () =>
        body<MediaUploadUrlResponse>(
          await sdkClient.createMediaUploadUrl({ matchId, contentLength, kind: kind as MediaKind })
        ),
      { matchId }
    ),

  /**
   * Request a presigned GET URL for an attachment. The server only issues one for a key under the
   * caller's own match, so a guessed key from another conversation is rejected here, not just hidden.
   */
  getMediaDownloadUrl: (matchId: string, objectKey: string): Promise<MediaDownloadUrlResponse> =>
    chatRest(
      async () => body<MediaDownloadUrlResponse>(await sdkClient.createMediaDownloadUrl({ matchId, objectKey })),
      { matchId }
    ),

  // --- Multi-device registry (wire v2) ---

  /**
   * Register (or refresh) this device in the caller's device registry.
   *
   * Registration does NOT claim the account-history key. It used to, first-write-wins, which left one
   * device holding the only copy and every later device permanently unable to read history. Epoch 1 is
   * established separately via `establishHistoryEpoch`, which requires a wrap set in the same call.
   *
   * The response carries the history PUBLIC key when an epoch exists, so this device can wrap NEW
   * messages to history right away.
   */
  registerDevice: (request: RegisterDeviceRequest): Promise<RegisterDeviceResponse> =>
    // Its DEVICE_REVOKED (with `signOut`) is handled by the registering manager (chat-encryption.ts).
    chatRest(async () =>
      body<RegisterDeviceResponse>(
        await sdkClient.registerDevice({ ...request, platform: request.platform as Platform })
      )
    ),

  /** Fetch the caller's own device registry. */
  getSelfDevices: (): Promise<DeviceRegistry> =>
    chatRest(async () => body<DeviceRegistry>(await sdkClient.listMyDevices({}))),

  /**
   * Fetch a peer's device registry for a shared match. The server authorizes the read against a
   * State-verified mutual match, so `matchId` is required.
   */
  getPeerDevices: (userId: string, matchId: string): Promise<DeviceRegistry> =>
    chatRest(async () => body<DeviceRegistry>(await sdkClient.getParticipantRegistry({ userId, matchId })), {
      matchId,
    }),

  /** Revoke (remove) a device from the caller's registry. */
  revokeDevice: (deviceId: string): Promise<void> =>
    chatRest(async () => {
      await sdkClient.revokeDevice({ deviceId });
    }),

  // --- Account history-key lifecycle (epochs + wraps) ---

  /**
   * The caller's history-key state: every epoch, which is active, and the active epoch's wraps.
   *
   * This is the read a device performs at sign-in to decide how to unlock — platform escrow, then a
   * device wrap, then the key stored in a passkey, then QR, then reset. Wrap ciphertext is returned because only this
   * account can open it; the server holds no key that would let it do so.
   */
  getHistoryState: (): Promise<HistoryState> =>
    chatRest(async () => body<HistoryState>(await sdkClient.getHistoryState({}))),

  /**
   * Establish a history epoch and make it active.
   *
   * Serves both the account's FIRST key (`expectedEpoch: 0`) and a RESET after every unlock method
   * has failed (pass the active epoch plus `horizonAt`). The wrap set is mandatory: an epoch with no
   * wraps would be unrecoverable from the moment it existed.
   *
   * A `false` result means another of the caller's devices established an epoch first — re-read
   * `getHistoryState` and unlock against the epoch that won rather than retrying.
   */
  establishHistoryEpoch: (request: EstablishEpochRequest): Promise<EstablishEpochResponse> =>
    chatRest(async () => body<EstablishEpochResponse>(await sdkClient.establishHistoryEpoch(request))),

  /**
   * Add or replace one wrap. Idempotent on (epoch, method, wrapId), so re-approving a device or
   * re-recording a passkey refreshes rather than accumulating rows.
   */
  putHistoryWrap: (request: PutWrapRequest): Promise<{ wraps: AhkWrapRecord }> =>
    chatRest(async () => body<{ wraps: AhkWrapRecord }>(await sdkClient.putHistoryWrap(request))),

  /** Revoke one unlock method — a retired device, or a passkey the user deleted. */
  revokeHistoryWrap: (epoch: number, method: WrapMethod, wrapId: string): Promise<void> =>
    chatRest(async () => {
      await sdkClient.revokeHistoryWrap({ epoch, method, wrapId });
    }),
};
