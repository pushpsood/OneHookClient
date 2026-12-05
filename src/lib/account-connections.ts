/**
 * Linked Google / Apple state in account settings, kept honest across a background refetch.
 *
 * After a link or unlink succeeds, settings shows the new state at once and then re-reads the identity
 * user to pick up details (the linked email). A read that lands before the write is visible would
 * otherwise flip the button back ("Link Google" right after linking). So a confirmed mutation sets an
 * expectation per provider, and a refetch that contradicts it keeps the confirmed state until a later
 * read agrees.
 */
export interface SocialState {
  googleId?: string;
  googleEmail?: string;
  appleId?: string;
  appleEmail?: string;
}

export type SocialProvider = 'google' | 'apple';

/** Linked (true) or unlinked (false) as confirmed by a successful mutation, not yet seen in a read. */
export type SocialExpectations = Partial<Record<SocialProvider, boolean>>;

/** Stand-in id while the refetch that returns the real one is in flight. */
export const LINKED_PLACEHOLDER = 'linked';

export function socialFromUser(user: Partial<SocialState> | null | undefined): SocialState {
  return {
    googleId: user?.googleId || undefined,
    googleEmail: user?.googleEmail || undefined,
    appleId: user?.appleId || undefined,
    appleEmail: user?.appleEmail || undefined,
  };
}

export function reconcileSocial(
  current: SocialState,
  server: SocialState,
  expected: SocialExpectations
): { state: SocialState; expected: SocialExpectations } {
  const next: SocialState = {};
  const remaining: SocialExpectations = {};
  for (const provider of ['google', 'apple'] as const) {
    const idKey = provider === 'google' ? 'googleId' : 'appleId';
    const emailKey = provider === 'google' ? 'googleEmail' : 'appleEmail';
    const serverLinked = Boolean(server[idKey]);
    const want = expected[provider];
    if (want === undefined || want === serverLinked) {
      next[idKey] = server[idKey];
      next[emailKey] = server[emailKey];
    } else {
      // Stale read: keep what the confirmed mutation established.
      next[idKey] = current[idKey];
      next[emailKey] = current[emailKey];
      remaining[provider] = want;
    }
  }
  return { state: next, expected: remaining };
}
