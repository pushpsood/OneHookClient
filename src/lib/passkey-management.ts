/**
 * Account settings > Passkeys: how the account's Cognito passkeys are shown, which one backs message
 * recovery, and what an add / remove failure says.
 *
 * A passkey "backs message recovery" when the active history epoch has a PRF wrap whose `wrapId` is that
 * passkey's credential id (chat-encryption.ts `addPasskeyUnlock`). Removing such a passkey also removes
 * its wrap (`revokePasskeyUnlock`, `DELETE /chat/history/wraps/{epoch}/PRF/{wrapId}`).
 */
import type { AuthWebAuthnCredential } from 'aws-amplify/auth';
import { normalizeCredentialId } from './chat-encryption';

export interface PasskeyRow {
  id: string;
  name: string;
  /** "This device's built-in passkey", "Security key or phone", or undefined when Cognito did not say. */
  kind?: string;
  createdAt?: Date;
  /** A just-added passkey shown before the list refetch returns it. */
  pending?: boolean;
}

export const PASSKEY_COPY = {
  duplicate: 'This passkey manager already has a OneHook passkey.',
  cancelled: 'Passkey wasn’t added.',
  addFailed: 'Could not add a passkey. Please try again.',
  added: 'Passkey added.',
  addedWithRecovery: 'Passkey added. It can now also restore your messages on a new device.',
  removed: 'Passkey removed.',
  removeFailed: 'Could not remove the passkey. Please try again.',
  recoveryNotUpdated:
    'Passkey removed, but message recovery couldn’t be updated, so it may still show as on. Open Account recovery to check.',
  listFailed: 'Could not load your passkeys.',
  usedForRecovery: 'Used for message recovery',
  newPasskey: 'New passkey',
} as const;

function attachmentLabel(attachment: string | undefined): string | undefined {
  if (attachment === 'platform') return 'Built into a device';
  if (attachment === 'cross-platform') return 'Security key or phone';
  return undefined;
}

export function toPasskeyRow(credential: AuthWebAuthnCredential, index: number): PasskeyRow | null {
  if (!credential.credentialId) return null;
  const created = credential.createdAt ? new Date(credential.createdAt) : undefined;
  return {
    id: credential.credentialId,
    name: credential.friendlyCredentialName?.trim() || `Passkey ${index + 1}`,
    kind: attachmentLabel(credential.authenticatorAttachment),
    createdAt: created && !Number.isNaN(created.getTime()) ? created : undefined,
  };
}

export function toPasskeyRows(credentials: AuthWebAuthnCredential[]): PasskeyRow[] {
  return credentials
    .map((credential, index) => toPasskeyRow(credential, index))
    .filter((row): row is PasskeyRow => row !== null);
}

/** True when the active epoch has a PRF wrap sealed to this passkey. */
export function backsRecovery(passkeyId: string, prfWrapIds: readonly string[]): boolean {
  const id = normalizeCredentialId(passkeyId);
  return prfWrapIds.some((wrapId) => normalizeCredentialId(wrapId) === id);
}

/**
 * The list after a background refetch. Server rows win; a pending placeholder survives only while the
 * server has not yet returned a passkey that was not there before the add (a lagging read must not make
 * the passkey the member just created disappear).
 */
export function reconcilePasskeys(
  current: readonly PasskeyRow[],
  server: readonly PasskeyRow[],
  knownBeforeAdd: ReadonlySet<string> | null
): PasskeyRow[] {
  const placeholders = current.filter((row) => row.pending);
  if (!placeholders.length || !knownBeforeAdd) return [...server];
  const serverHasNew = server.some((row) => !knownBeforeAdd.has(row.id));
  return serverHasNew ? [...server] : [...server, ...placeholders];
}

/** Error name (Amplify's PasskeyError or the raw DOMException) of a failed registration. */
function errorName(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  return String((err as { name?: unknown }).name ?? '');
}

export type PasskeyAddFailure = { kind: 'cancelled' | 'duplicate' | 'error'; message: string };

/** Maps a failed `associateWebAuthnCredential` to what the member is told. */
export function describePasskeyAddError(err: unknown): PasskeyAddFailure {
  const name = errorName(err);
  const message = err instanceof Error ? err.message : '';
  // Amplify maps the browser's InvalidStateError (excludeCredentials matched) to PasskeyAlreadyExists.
  if (name === 'PasskeyAlreadyExists' || name === 'InvalidStateError') {
    return { kind: 'duplicate', message: PASSKEY_COPY.duplicate };
  }
  if (/PasskeyRegistrationCanceled|NotAllowedError|AbortError|PasskeyOperationAborted/.test(name)) {
    return { kind: 'cancelled', message: PASSKEY_COPY.cancelled };
  }
  return { kind: 'error', message: message || PASSKEY_COPY.addFailed };
}
