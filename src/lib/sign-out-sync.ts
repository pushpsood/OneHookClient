/**
 * Signing out in one tab signs out every tab of this browser.
 *
 * All tabs share Amplify's tokens (localStorage), so after a sign-out elsewhere the other tabs have no
 * session, yet they kept showing the app with the old account's state and in-memory keys. The tab
 * that signs out announces it ({@link announceSignOut}, called by `CognitoAuthService.logout`); every
 * other tab hears it ({@link onSignedOutElsewhere}) and drops its signed-in state
 * (hooks/use-sign-out-sync.ts).
 *
 * A BroadcastChannel carries the message; a localStorage write (whose `storage` event reaches the
 * other tabs) covers browsers without one. Neither reaches the announcing tab itself. A tab that
 * hears both acts once (the listener only acts while signed in).
 */

const CHANNEL_NAME = 'onehook-auth';
export const SIGN_OUT_STORAGE_KEY = 'onehook:signed-out-at';
const SIGNED_OUT = 'signed-out';

let channel: BroadcastChannel | null | undefined;

function authChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  } catch {
    channel = null;
  }
  return channel;
}

/** Tells the other tabs this browser signed out. Never throws. */
export function announceSignOut(): void {
  try {
    authChannel()?.postMessage({ type: SIGNED_OUT });
  } catch {
    /* closed channel: the storage event still reaches the other tabs */
  }
  try {
    window.localStorage.setItem(SIGN_OUT_STORAGE_KEY, String(Date.now()));
  } catch {
    /* storage unavailable */
  }
}

/** Calls `listener` when another tab of this browser signs out. Returns the unsubscribe. */
export function onSignedOutElsewhere(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onMessage = (event: MessageEvent) => {
    if ((event.data as { type?: unknown } | null)?.type === SIGNED_OUT) listener();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === SIGN_OUT_STORAGE_KEY && event.newValue) listener();
  };
  const ch = authChannel();
  ch?.addEventListener('message', onMessage);
  window.addEventListener('storage', onStorage);
  return () => {
    ch?.removeEventListener('message', onMessage);
    window.removeEventListener('storage', onStorage);
  };
}

/** Test-only: forget the channel between cases. */
export function resetSignOutSyncForTests(): void {
  try {
    channel?.close();
  } catch {
    /* ignore */
  }
  channel = undefined;
}
