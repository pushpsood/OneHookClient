/**
 * Copy for hooks, hook requests and the downgrade chooser (docs/chat-only-profiles.md §6.2, §7.2-7.6).
 * The web app has no i18n framework; strings live with the feature, as in moderation/report/strings.ts.
 * Pure functions, so the wording rules are unit-tested.
 */
import type { HookOrigin } from '../../types';
import { errorCode, errorStatus } from '../../lib/api-errors';

export const DAILY_HOOK_REQUEST_LIMIT = 20;

export const HOOK_COPY = {
  lockedRequest: 'Unhook to see this request',
  lockedRequestDetail:
    'The sender is hidden while your connection is occupied.',
  requestChanged: 'Your last request changed. Review the latest details before sending.',
  dailyLimit: `You’ve reached the limit of ${DAILY_HOOK_REQUEST_LIMIT} requests today. Try again after midnight UTC. Your last request is unchanged.`,
  suspendedTitle: 'This chat is paused',
  suspendedBody:
    'You can still read this chat. Messages and calls are paused while one of you chooses a connection to keep.',
  suspendedComposer: 'This chat is paused',
  // An archived conversation (docs/archives.md): read-only for both members. Archive UI ships on iOS
  // first; the web only explains a refused write and drops the chat on the next state refresh.
  archivedTitle: 'This conversation is archived',
  archivedBody: 'You can still read it. New messages are paused.',
  archivedComposer: 'This conversation is archived',
  // The other member ended the hook or is deleting their account (account deletion stage 1): read-only
  // until it is erased. Deliberately neutral, like the HOOK_ENDED notification.
  endedTitle: 'This conversation has ended',
  endedBody: "It's no longer available.",
  endedComposer: 'This conversation has ended',
  noRequests: 'No requests right now.',
} as const;

/** How the hook formed, for the chat list and the chooser. */
export function originLabel(origin: HookOrigin | string | undefined): string {
  return origin === 'REQUEST' ? 'Connected by username' : 'Matched in discovery';
}

/** "12 Mar 2026" style, in the reader's locale. Epoch seconds in. */
export function formatDay(epochSeconds: number | undefined, locale?: string): string {
  if (!epochSeconds) return '';
  return new Date(epochSeconds * 1000).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** The downgrade chooser's explanation, with the auto-keep deadline when State gives one. */
export function selectionExplainer(keepLimit: number, total: number, deadline?: number, locale?: string): string {
  const keep = keepLimit === 1 ? 'one hook' : `${keepLimit} hooks`;
  const lead = `OneHook allows ${keep}, and you have ${total}. Choose which to keep. The others end and their chats are erased.`;
  const auto = keepLimit === 1 ? 'your most recently active chat' : `your ${keepLimit} most recently active chats`;
  return deadline
    ? `${lead} If you don't choose by ${formatDay(deadline, locale)}, we'll keep ${auto}.`
    : `${lead} If you don't choose, we'll keep ${auto} after 7 days.`;
}

/**
 * Copy for a failed `POST /state/hook-requests`. Only the caller's OWN state may produce an error;
 * anything about the recipient is indistinguishable from success (R4), so nothing here mentions them.
 */
export function sendRequestErrorCopy(err: unknown): string {
  switch (errorCode(err)) {
    case 'HOOK_REQUEST_CHANGED':
      return HOOK_COPY.requestChanged;
    case 'HOOK_REQUEST_DAILY_LIMIT':
      return HOOK_COPY.dailyLimit;
    case 'CONNECTION_LIMIT':
      return 'You can have one active hook. Free your connection to send a request.';
    case 'SELECTION_REQUIRED':
      return 'Choose which hooks to keep first.';
    case 'NOT_READY':
      return 'Finish setting up your profile first.';
    default:
      return errorStatus(err) === 400
        ? 'Check the username and try again.'
        : "We couldn't send that request. Please try again.";
  }
}

/** Copy for a failed accept: 409 CONNECTION_LIMIT, 404 REQUEST_UNAVAILABLE. */
export function acceptRequestErrorCopy(err: unknown): string {
  if (errorCode(err) === 'CONNECTION_LIMIT') {
    return 'Review your current connection before accepting this request.';
  }
  if (errorStatus(err) === 404) return 'This request is no longer available.';
  return "We couldn't accept that request. Please try again.";
}

/** Banner, toast and composer copy for a read-only conversation, by why it is read-only. */
export function readOnlyCopy(reason: 'ARCHIVED' | 'ENDED' | 'PAUSED'): { title: string; body: string; composer: string } {
  if (reason === 'ENDED') {
    return { title: HOOK_COPY.endedTitle, body: HOOK_COPY.endedBody, composer: HOOK_COPY.endedComposer };
  }
  return reason === 'ARCHIVED'
    ? { title: HOOK_COPY.archivedTitle, body: HOOK_COPY.archivedBody, composer: HOOK_COPY.archivedComposer }
    : { title: HOOK_COPY.suspendedTitle, body: HOOK_COPY.suspendedBody, composer: HOOK_COPY.suspendedComposer };
}
