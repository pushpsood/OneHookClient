/**
 * Chat refusals the whole app reacts to, whichever call met them (OneHookBackend chat.smithy):
 *
 *  - `DEVICE_REVOKED` (403): this device was removed from the account, or this sign-in is a removed
 *    device's. `RegisterDevice` also says `signOut`: `false` only when the member signed in again after
 *    the removal, so the device deletes its keys and registers as a new device WITHOUT signing out (it
 *    already signed out once). Absent or `true`: sign out. Every other Chat route answers a removed
 *    device's sign-in with a bare `DEVICE_REVOKED` (no `signOut`), handled like the refused
 *    registration;
 *  - a conversation that is over: AppSync `getMessages` and the match subscriptions answer errorType
 *    `Unauthorized` with `errorInfo.reason` `CONVERSATION_ERASED`; `GET /chat/registry/{userId}`
 *    answers 403 `CONVERSATION_ERASED` (the conversation and its messages are gone, handled like
 *    `HOOK_ENDED`) or 403 `CONVERSATION_ENDED` (the other member is deleting their account; read-only
 *    until it is erased).
 *
 * The SDK types `signOut` only on RegisterDevice's `DeviceRevokedError`, and these codes reach the app
 * through REST and AppSync alike, so everything is read from the error, its `details` (ApiError keeps the
 * SDK exception there) and Amplify's error shapes.
 *
 * api/chat.ts reports what it meets here; the app shell (AppContent) applies it.
 */
import { GraphQLOperationError } from '../api/graphql-error';
import { errorCode } from './api-errors';

export type ConversationClosedReason = 'ERASED' | 'ENDED';

const CLOSED_CODES: Record<string, ConversationClosedReason> = {
  CONVERSATION_ERASED: 'ERASED',
  CONVERSATION_ENDED: 'ENDED',
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** The error, its `details` and its `errors[]` entries (Amplify's `{data, errors}` rejection). */
function sources(err: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const add = (value: unknown) => {
    const r = record(value);
    if (r && !out.includes(r)) out.push(r);
  };
  add(err);
  add(record(err)?.details);
  for (const base of [...out]) {
    const errors = base.errors;
    if (Array.isArray(errors)) errors.forEach(add);
  }
  return out;
}

function reasonOf(info: unknown): ConversationClosedReason | null {
  const reason = record(info)?.reason;
  return typeof reason === 'string' ? CLOSED_CODES[reason] ?? null : null;
}

/**
 * A subscription that failed to start: Amplify reports `{errors: [{message: 'Connection failed:
 * <the AppSync payload as JSON>'}]}`, the payload carrying `errors[].errorInfo.reason`.
 */
function reasonInText(text: unknown): ConversationClosedReason | null {
  if (typeof text !== 'string' || !text.includes('CONVERSATION_')) return null;
  const json = text.indexOf('{');
  if (json >= 0) {
    try {
      for (const entry of sources(JSON.parse(text.slice(json)))) {
        const reason = reasonOf(entry.errorInfo);
        if (reason) return reason;
      }
    } catch {
      /* not JSON: fall back to the exact pair below */
    }
  }
  const match = /"reason"\s*:\s*"(CONVERSATION_ERASED|CONVERSATION_ENDED)"/.exec(text);
  return match ? CLOSED_CODES[match[1]] : null;
}

/** Why the conversation is over (`ERASED` / `ENDED`), or null when the error is not about that. */
export function conversationClosedReason(err: unknown): ConversationClosedReason | null {
  if (err instanceof GraphQLOperationError) {
    const reason = reasonOf(err.errorInfo);
    if (reason) return reason;
  }
  const code = errorCode(err);
  if (code && CLOSED_CODES[code]) return CLOSED_CODES[code];
  for (const source of sources(err)) {
    const reason = reasonOf(source.errorInfo) ?? reasonInText(source.message);
    if (reason) return reason;
    const sourceCode = source.code;
    if (typeof sourceCode === 'string' && CLOSED_CODES[sourceCode]) return CLOSED_CODES[sourceCode];
  }
  return null;
}

/** True for a Chat `DEVICE_REVOKED` refusal. */
export function isDeviceRevoked(err: unknown): boolean {
  return errorCode(err) === 'DEVICE_REVOKED' || sources(err).some((s) => s.code === 'DEVICE_REVOKED');
}

/**
 * Whether a `DEVICE_REVOKED` refusal asks this device to sign out: true unless it says `signOut: false`
 * (the member signed in again after the removal).
 */
export function deviceRevokedSignsOut(err: unknown): boolean {
  return !sources(err).some((s) => s.signOut === false);
}

type DeviceRevokedListener = (err: unknown) => void;
type ConversationClosedListener = (matchId: string, reason: ConversationClosedReason) => void;

const deviceRevokedListeners = new Set<DeviceRevokedListener>();
const conversationClosedListeners = new Set<ConversationClosedListener>();

/** Called for every Chat REST refusal `DEVICE_REVOKED` except RegisterDevice's (handled where it is made). */
export function onChatDeviceRevoked(listener: DeviceRevokedListener): () => void {
  deviceRevokedListeners.add(listener);
  return () => deviceRevokedListeners.delete(listener);
}

export function reportChatDeviceRevoked(err: unknown): void {
  for (const listener of deviceRevokedListeners) listener(err);
}

/** Called whenever a Chat call learns that a conversation is over. */
export function onConversationClosed(listener: ConversationClosedListener): () => void {
  conversationClosedListeners.add(listener);
  return () => conversationClosedListeners.delete(listener);
}

export function reportConversationClosed(matchId: string, reason: ConversationClosedReason): void {
  if (!matchId) return;
  for (const listener of conversationClosedListeners) listener(matchId, reason);
}

/** Reports `err` when it says the conversation `matchId` is over, and returns the reason (or null). */
export function reportIfConversationClosed(matchId: string | undefined, err: unknown): ConversationClosedReason | null {
  const reason = conversationClosedReason(err);
  if (reason && matchId) reportConversationClosed(matchId, reason);
  return reason;
}
