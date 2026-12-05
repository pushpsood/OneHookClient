/**
 * "Something about the account's sign-in methods or message-history keys changed" signal.
 *
 * The web has no shared query cache for identity / recovery state: account settings, the chat devices
 * card and Profile > Account recovery each read it themselves. After a mutation in one of them (a
 * passkey added or removed, recovery set up, a history reset) this tells the others to refetch in the
 * background instead of showing what they read before.
 */
export type AccountChange = 'passkeys' | 'recovery' | 'history-reset' | 'identity';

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
