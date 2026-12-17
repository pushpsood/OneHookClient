/**
 * "Something about the account's sign-in methods or message-history keys changed" signal.
 *
 * The web has no shared query cache for identity / recovery state: account settings, the chat devices
 * card and Profile > Account recovery each read it themselves. After a mutation in one of them (a
 * passkey added or removed, recovery set up, a history reset) this tells the others to refetch in the
 * background instead of showing what they read before.
 */
/** `devices`: one of the account's devices was removed elsewhere (a live DEVICE_REMOVED notification). */
export type AccountChange = 'passkeys' | 'recovery' | 'history-reset' | 'identity' | 'devices';

const EVENT = 'onehook:account-changed';

export function notifyAccountChanged(change: AccountChange): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<AccountChange>(EVENT, { detail: change }));
}

/** Subscribes to account changes; returns the unsubscribe function. */
export function onAccountChanged(listener: (change: AccountChange) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => listener((event as CustomEvent<AccountChange>).detail);
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}

const OPEN_RECOVERY_EVENT = 'onehook:open-account-recovery';

/**
 * Asks the account recovery panel (Settings > Account recovery, Profile > Account recovery) to open: the
 * "Set up recovery" button of the Remove all other devices warning (DeviceManagementCard).
 */
export function requestAccountRecoveryOpen(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_RECOVERY_EVENT));
}

/** Subscribes to {@link requestAccountRecoveryOpen}; returns the unsubscribe function. */
export function onAccountRecoveryOpenRequested(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(OPEN_RECOVERY_EVENT, listener);
  return () => window.removeEventListener(OPEN_RECOVERY_EVENT, listener);
}
