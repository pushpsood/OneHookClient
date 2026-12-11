/**
 * The passkeys this browser has used or created, per account (localStorage). Fix / Update / Save target
 * only these, so the browser never shows its "use a phone" QR screen for a passkey that isn't here
 * (OneHookBackend docs/history-restore-plan.md §4.1).
 *
 * Ids are stored base64url without padding. Not secret: a credential id only names a passkey.
 */

const PREFIX = 'onehook.knownPasskeys';
const MAX_IDS = 20;

/** One spelling for a credential id: base64url, no padding. */
export function normalizeCredentialId(id: string): string {
  return id.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function storageKey(userId: string): string {
  return `${PREFIX}.${userId}`;
}

export function knownPasskeys(userId: string | undefined): string[] {
  if (!userId) return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]') as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
  } catch {
    return [];
  }
}

function save(userId: string, ids: string[]): void {
  try {
    if (ids.length === 0) localStorage.removeItem(storageKey(userId));
    else localStorage.setItem(storageKey(userId), JSON.stringify(ids.slice(-MAX_IDS)));
  } catch {
    /* private mode: nothing remembered */
  }
}

export function rememberKnownPasskey(userId: string | undefined, credentialId: string | null | undefined): void {
  if (!userId || !credentialId) return;
  const id = normalizeCredentialId(credentialId);
  const ids = knownPasskeys(userId).filter((known) => known !== id);
  save(userId, [...ids, id]);
}

export function forgetKnownPasskey(userId: string | undefined, credentialId: string): void {
  if (!userId) return;
  const id = normalizeCredentialId(credentialId);
  save(userId, knownPasskeys(userId).filter((known) => known !== id));
}

export function isKnownPasskey(userId: string | undefined, credentialId: string): boolean {
  return knownPasskeys(userId).includes(normalizeCredentialId(credentialId));
}

