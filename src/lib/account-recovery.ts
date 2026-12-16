/**
 * Account recovery on web: a passkey that holds the history key (largeBlob), so signing in with it on
 * another device restores message history (OneHookBackend docs/history-restore-plan.md §4–§5).
 *
 * `setUpRestorePasskey` is the one "add a passkey" flow (§5.3), used by Profile > Passkeys, Account
 * recovery, onboarding, the post-QR offer and the sign-up offer:
 *  1. read the account's Cognito passkeys and their status records (silent);
 *  2. a passkey this browser has used is reused; otherwise one is created (only where this device can);
 *     if the provider already has one (InvalidStateError), it is used through a picker limited to this
 *     account's passkeys;
 *  3. one more prompt stores the key in it: at once while the browser still has the tap's activation
 *     (Chrome), otherwise after one tap on an inline "Save messages to this passkey" step (Safari).
 * Recovery is optional: nothing here blocks sign-in, chat or device registration.
 */
import { ChatEncryptionManager, type PasskeyRecord } from './chat-encryption';
import { getCognitoAuth } from './cognito-auth';
import { canCreatePasskeyHere, type PasskeyWriteResult } from './passkey-blob';
import type { CreatedPasskey } from './sign-in-passkey';
import { knownPasskeys, normalizeCredentialId, rememberKnownPasskey } from './known-passkeys';
import { orphanRecords, passkeyStatus, recoveryChecklist, type RecoveryChecklist } from './passkey-status';
import { errorMessage } from './api-errors';

export type RecoveryStatus = 'finished' | 'not-finished';

export type PasskeySetupResult =
  /** A passkey now restores messages (or already did). */
  | { kind: 'protected'; credentialId?: string }
  /** The passkey's provider can't store the key. */
  | { kind: 'signs-in-only'; credentialId: string }
  /** A passkey exists for sign-in, but the key isn't in it (second prompt cancelled, or no key here). */
  | { kind: 'not-stored'; credentialId?: string }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' }
  | { kind: 'error'; message: string };

/**
 *  - `recovery`: does nothing when the account already has a restore passkey;
 *  - `add`: Profile > Passkeys "Add a passkey";
 *  - `save-restoring`: create a new passkey even if this browser knows one ("Signs in only" case);
 *  - `fix`: store the key in one known passkey (Fix / Update), see `storeInKnownPasskey`.
 */
export type PasskeySetupMode = 'recovery' | 'add' | 'save-restoring';

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Macintosh|Mac OS X|iPhone|iPad|iPod/.test(navigator.userAgent ?? '');
}

export const RECOVERY_COPY = {
  unsupported:
    'This browser can’t create a passkey. You can set this up on another device from Profile > Account recovery.',
  cancelled: 'Recovery wasn’t set up. You can try again, or skip for now.',
  notStored: 'Your passkey signs you in, but it doesn’t restore your messages yet. You can fix this from Profile > Passkeys.',
  signsInOnly: 'This passkey signs you in but can’t restore your messages. You can save one that can.',
  failed: 'We couldn’t set up recovery. Please try again.',
  /** Inline while the second prompt is up. */
  saving: 'Saving your messages to this passkey, so they open on your other devices.',
  /** Inline next to the save button when the browser needs another tap first. */
  secondPrompt: 'One more Face ID, Touch ID or PIN saves your messages to this passkey, so they open on your other devices.',
  saveButton: 'Save messages to this passkey',
  duplicate: () =>
    isApplePlatform()
      ? 'Your iCloud Keychain already has a passkey for this account, so we’ll use it.'
      : 'This device already has a passkey for this account, so we’ll use it.',
  noKeyHere: 'This browser can’t read your earlier messages yet, so there is nothing to save to the passkey.',
} as const;

/** The calls the setup makes, injectable for tests. */
export interface PasskeySetupDeps {
  /** Registers this device for encrypted chat and creates the history key if the account has none. */
  initialize(): Promise<void>;
  records(): Promise<{ activeEpoch?: number; records: PasskeyRecord[]; holdsActiveKey: boolean }>;
  /** Credential ids of the account's passkeys (Cognito). */
  listPasskeyIds(): Promise<string[]>;
  /** Passkeys this browser has used or created for this account. */
  knownIds(): string[];
  canCreate(): Promise<boolean>;
  /** Creates a passkey (Cognito WebAuthn registration). Throws when cancelled or a duplicate. */
  createPasskey(): Promise<CreatedPasskey | null>;
  /** Stores the key in one passkey (one id: targeted) or one of several (picker limited to them). */
  storeKey(credentialIds: string | string[]): Promise<{ result: PasskeyWriteResult; credentialId: string | null }>;
  recordSignInOnly(credentialId: string): Promise<void>;
  rememberPasskey(credentialId: string): void;
  /** True while the page still has transient user activation, so a WebAuthn call can start now. */
  hasActivation(): boolean;
  /** Shows `message` inline while the second prompt is up; null hides it. */
  notice(message: string | null): void;
  /**
   * Shows `message` inline with a "Save messages to this passkey" button and resolves true on its tap
   * (the tap is the activation the prompt needs); false for "Not now".
   */
  confirm(message: string): Promise<boolean>;
}

/** The inline step the screens render (see `usePasskeyStorePrompt`). */
export interface PasskeyStoreStep {
  notice(message: string | null): void;
  confirm(message: string): Promise<boolean>;
}

/**
 * `navigator.userActivation.isActive`: Chrome keeps a tap's activation for about 5 s, through the first
 * passkey prompt; Safari uses it up on the first credentials call. False where the API is missing.
 */
export function hasTransientActivation(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation?.isActive === true;
}

export function recoveryDepsFor(userId: string, step: PasskeyStoreStep): PasskeySetupDeps {
  const manager = new ChatEncryptionManager(userId);
  return {
    initialize: () => manager.initialize(),
    records: () => manager.passkeyRecords(),
    listPasskeyIds: async () =>
      (await getCognitoAuth().listPasskeys()).map((c) => c.credentialId).filter((id): id is string => Boolean(id)),
    knownIds: () => knownPasskeys(userId),
    canCreate: () => canCreatePasskeyHere(),
    createPasskey: () => getCognitoAuth().registerPasskey(),
    storeKey: (ids) => manager.storeKeyInPasskey(ids),
    recordSignInOnly: (id) => manager.recordPasskeySignInOnly(id),
    rememberPasskey: (id) => rememberKnownPasskey(userId, id),
    hasActivation: hasTransientActivation,
    notice: (message) => step.notice(message),
    confirm: (message) => step.confirm(message),
  };
}

/** True for a WebAuthn / provider sheet the member closed rather than a failure. */
export function isCancelError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { name, message } = err as { name?: unknown; message?: unknown };
  return /cancel|NotAllowedError|AbortError/i.test(`${String(name ?? '')} ${String(message ?? '')}`);
}

/** True when the provider refused to create a second passkey for this account (excludeCredentials). */
export function isDuplicateError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = String((err as { name?: unknown }).name ?? '');
  return name === 'PasskeyAlreadyExists' || name === 'InvalidStateError';
}

function resultOfWrite(write: { result: PasskeyWriteResult; credentialId: string | null }, fallbackId?: string): PasskeySetupResult {
  const credentialId = write.credentialId ?? fallbackId;
  switch (write.result) {
    case 'written':
      return { kind: 'protected', credentialId: credentialId ?? undefined };
    case 'unsupported':
      return credentialId ? { kind: 'signs-in-only', credentialId } : { kind: 'not-stored' };
    case 'cancelled':
      return { kind: 'not-stored', credentialId: credentialId ?? undefined };
    default:
      return { kind: 'error', message: RECOVERY_COPY.failed };
  }
}

async function storeWithNotice(
  deps: PasskeySetupDeps,
  lead: string | null,
  target: string | string[]
): Promise<{ result: PasskeyWriteResult; credentialId: string | null }> {
  deps.notice(withLead(lead, RECOVERY_COPY.saving));
  try {
    return await deps.storeKey(target);
  } finally {
    deps.notice(null);
  }
}

function withLead(lead: string | null, text: string): string {
  return lead ? `${lead} ${text}` : text;
}

/**
 * The second prompt (storing the key). With the tap's activation still there it starts at once, the
 * reason shown inline. Without it (or after a closed sheet, which looks the same as a missing
 * activation: NotAllowedError), one inline "Save messages to this passkey" tap starts it.
 * `lead` is shown before the reason (the "already has a passkey" note).
 */
async function storeKeyStep(
  deps: PasskeySetupDeps,
  lead: string | null,
  target: string | string[],
  fallbackId?: string
): Promise<PasskeySetupResult> {
  try {
    if (deps.hasActivation()) {
      const write = await storeWithNotice(deps, lead, target);
      if (write.result !== 'cancelled') return resultOfWrite(write, fallbackId);
    }
    if (!(await deps.confirm(withLead(lead, RECOVERY_COPY.secondPrompt)))) return { kind: 'not-stored', credentialId: fallbackId };
    return resultOfWrite(await storeWithNotice(deps, lead, target), fallbackId);
  } catch {
    return { kind: 'error', message: RECOVERY_COPY.failed };
  }
}

/** The "add a passkey" flow of §5.3. Call it from a user gesture. */
export async function setUpRestorePasskey(
  deps: PasskeySetupDeps,
  mode: PasskeySetupMode = 'recovery'
): Promise<PasskeySetupResult> {
  let state: Awaited<ReturnType<PasskeySetupDeps['records']>>;
  let accountIds: string[];
  try {
    await deps.initialize();
    [state, accountIds] = await Promise.all([deps.records(), deps.listPasskeyIds()]);
  } catch {
    return { kind: 'error', message: RECOVERY_COPY.failed };
  }

  const statusOf = (id: string) => passkeyStatus(id, state.records, state.activeEpoch);
  if (mode === 'recovery' && accountIds.some((id) => statusOf(id) === 'restores')) return { kind: 'protected' };

  // A passkey this browser already used: reuse it rather than make a duplicate.
  if (mode !== 'save-restoring') {
    const known = new Set(deps.knownIds().map(normalizeCredentialId));
    const reusable = accountIds.filter((id) => known.has(normalizeCredentialId(id)) && statusOf(id) !== 'signs-in-only');
    if (reusable.length > 0) {
      const restoring = reusable.find((id) => statusOf(id) === 'restores');
      if (restoring) return { kind: 'protected', credentialId: restoring };
      if (!state.holdsActiveKey) return { kind: 'not-stored', credentialId: reusable[0] };
      return storeKeyStep(deps, null, reusable[0], reusable[0]);
    }
  }

  // Creation only where this device can make a passkey itself: no QR screen, no empty picker.
  if (!(await deps.canCreate())) return { kind: 'unsupported' };

  let created: CreatedPasskey | null;
  try {
    created = await deps.createPasskey();
  } catch (err) {
    if (isDuplicateError(err)) {
      // The provider already has one of this account's passkeys: use it, through a picker limited to them.
      if (accountIds.length === 0) return { kind: 'error', message: RECOVERY_COPY.failed };
      if (!state.holdsActiveKey) return { kind: 'not-stored' };
      return storeKeyStep(deps, RECOVERY_COPY.duplicate(), accountIds);
    }
    if (isCancelError(err)) return { kind: 'cancelled' };
    return { kind: 'error', message: errorMessage(err, RECOVERY_COPY.failed) };
  }
  if (!created) return { kind: 'not-stored' };
  deps.rememberPasskey(created.credentialId);

  if (created.largeBlobSupported === false) {
    await deps.recordSignInOnly(created.credentialId);
    return { kind: 'signs-in-only', credentialId: created.credentialId };
  }
  if (!state.holdsActiveKey) return { kind: 'not-stored', credentialId: created.credentialId };
  return storeKeyStep(deps, null, created.credentialId, created.credentialId);
}

/** Fix / Update: stores the current key in one passkey this browser knows (one prompt). */
export async function storeInKnownPasskey(userId: string, credentialId: string): Promise<PasskeySetupResult> {
  try {
    return resultOfWrite(await new ChatEncryptionManager(userId).storeKeyInPasskey(credentialId), credentialId);
  } catch {
    return { kind: 'error', message: RECOVERY_COPY.failed };
  }
}

export interface PasskeyOverview {
  /** The account's passkeys, as Cognito lists them. */
  credentialIds: string[];
  records: PasskeyRecord[];
  activeEpoch?: number;
  holdsActiveKey: boolean;
  checklist: RecoveryChecklist;
}

/**
 * The account's passkeys with their records. Records for passkeys no longer in the Cognito list are
 * left out and deleted in the background.
 */
export async function readPasskeyOverview(
  manager: ChatEncryptionManager,
  credentialIds: string[],
  knownIds: readonly string[] = []
): Promise<PasskeyOverview> {
  const { activeEpoch, records, holdsActiveKey } = await manager.passkeyRecords();
  const orphans = orphanRecords(records, credentialIds);
  if (orphans.length > 0) {
    void (async () => {
      for (const id of new Set(orphans.map((r) => normalizeCredentialId(r.wrapId)))) {
        await manager.revokePasskeyRecords(id).catch(() => undefined);
      }
    })();
  }
  const current = records.filter((r) => !orphans.includes(r));
  return {
    credentialIds,
    records: current,
    activeEpoch,
    holdsActiveKey,
    checklist: recoveryChecklist(credentialIds, current, activeEpoch, knownIds),
  };
}

/** The member's recovery checklist, or null when it can't be read. */
export async function readRecoveryChecklist(userId: string): Promise<RecoveryChecklist | null> {
  try {
    const ids = (await getCognitoAuth().listPasskeys()).map((c) => c.credentialId).filter((id): id is string => Boolean(id));
    return (await readPasskeyOverview(new ChatEncryptionManager(userId), ids, knownPasskeys(userId))).checklist;
  } catch {
    return null;
  }
}

export function recoveryStatusOf(checklist: RecoveryChecklist): RecoveryStatus {
  return checklist.finished ? 'finished' : 'not-finished';
}
