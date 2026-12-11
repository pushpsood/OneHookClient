/**
 * Whether each passkey restores messages, and the recovery checklist, derived from the account's
 * Cognito passkey list plus the passkey status records on the server (OneHookBackend
 * docs/history-restore-plan.md §4).
 */
import type { PasskeyRecord } from './chat-encryption';
import { normalizeCredentialId } from './known-passkeys';

/**
 *  - `restores`: the passkey holds the active epoch's key;
 *  - `needs-update`: it holds an older epoch's key only;
 *  - `not-yet`: no record (a cancelled or failed store);
 *  - `signs-in-only`: its provider can't store the key.
 */
export type PasskeyRestoreStatus = 'restores' | 'needs-update' | 'not-yet' | 'signs-in-only';

export const PASSKEY_STATUS_COPY: Record<PasskeyRestoreStatus, string> = {
  restores: 'Restores your messages',
  'needs-update': 'Needs update',
  'not-yet': 'Doesn’t restore messages yet',
  'signs-in-only': 'Signs in only',
};

export const PASSKEY_ACTION_COPY = {
  fix: 'Fix',
  update: 'Update',
  saveRestoring: 'Save a passkey that restores messages',
  notHere: 'Open OneHook on a device that has this passkey',
  signsInOnly: 'This passkey signs you in but can’t restore your messages. You can save one that can.',
} as const;

export function passkeyStatus(
  credentialId: string,
  records: readonly PasskeyRecord[],
  activeEpoch: number | undefined
): PasskeyRestoreStatus {
  const id = normalizeCredentialId(credentialId);
  const mine = records.filter((r) => normalizeCredentialId(r.wrapId) === id);
  if (activeEpoch && mine.some((r) => r.method === 'PASSKEY_BLOB' && r.epoch === activeEpoch)) return 'restores';
  if (mine.some((r) => r.method === 'PASSKEY_SIGNIN_ONLY')) return 'signs-in-only';
  if (mine.some((r) => r.method === 'PASSKEY_BLOB')) return 'needs-update';
  return 'not-yet';
}

/** Records whose passkey is no longer in the account's Cognito list (ignored, and deleted when seen). */
export function orphanRecords(records: readonly PasskeyRecord[], cognitoIds: readonly string[]): PasskeyRecord[] {
  const listed = new Set(cognitoIds.map(normalizeCredentialId));
  return records.filter((r) => !listed.has(normalizeCredentialId(r.wrapId)));
}

/** What a passkey row offers on this device. */
export type PasskeyRowAction = 'fix' | 'update' | 'save-restoring' | 'not-here' | null;

/**
 * Fix and Update need this device to hold the current key and to know the passkey (used or created in
 * this browser). Otherwise the row says to open OneHook where that passkey is.
 */
export function passkeyRowAction(
  status: PasskeyRestoreStatus,
  known: boolean,
  holdsActiveKey: boolean
): PasskeyRowAction {
  if (status === 'restores') return null;
  if (status === 'signs-in-only') return 'save-restoring';
  if (!known || !holdsActiveKey) return 'not-here';
  return status === 'needs-update' ? 'update' : 'fix';
}

export interface RecoveryChecklist {
  /** At least one passkey in the Cognito list restores messages for the active epoch. */
  passkeyDone: boolean;
  /** Every passkey the account has is "Signs in only". */
  onlySignInPasskeys: boolean;
  /** The checklist is finished. On the web the iCloud checkpoint is information only. */
  finished: boolean;
  /**
   * The action for the open passkey checkpoint: Fix / Update a passkey this browser knows, else
   * create one. Null when done.
   */
  passkeyAction: 'create' | 'fix' | 'update' | null;
}

export function recoveryChecklist(
  cognitoIds: readonly string[],
  records: readonly PasskeyRecord[],
  activeEpoch: number | undefined,
  knownIds: readonly string[] = []
): RecoveryChecklist {
  const statuses = cognitoIds.map((id) => passkeyStatus(id, records, activeEpoch));
  // "Signs in only" never counts, however many the account has.
  const passkeyDone = statuses.includes('restores');
  const known = new Set(knownIds.map(normalizeCredentialId));
  const knownStatuses = cognitoIds
    .filter((id) => known.has(normalizeCredentialId(id)))
    .map((id) => passkeyStatus(id, records, activeEpoch));
  const passkeyAction = passkeyDone
    ? null
    : knownStatuses.includes('needs-update')
      ? 'update'
      : knownStatuses.includes('not-yet')
        ? 'fix'
        : 'create';
  return {
    passkeyDone,
    onlySignInPasskeys: statuses.length > 0 && statuses.every((s) => s === 'signs-in-only'),
    finished: passkeyDone,
    passkeyAction,
  };
}

export const RECOVERY_CHECKLIST_COPY = {
  finished: 'Recovery finished',
  notFinished: 'Not finished',
  passkeyStep: 'A passkey that restores your messages',
  passkeyMissing: 'Create a passkey that restores messages',
  fix: 'Fix',
  update: 'Update',
  onlySignIn: 'Your passkey signs you in but can’t restore your messages.',
  icloudStep: 'iCloud Keychain backup',
  icloudInfo: 'Set up on your iPhone',
} as const;
