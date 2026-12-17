import {
  ChatApi,
  type DeviceRecord,
  type DeviceRegistry,
  type EstablishEpochResponse,
  type HistoryState,
} from '../api/chat';
import { unwrapWithDeviceKey, wrapToDeviceKey } from './ahk-wrap';
import { writePasskey, type PasskeyRead, type PasskeyWriteResult } from './passkey-blob';
import { takeSignInPasskey } from './sign-in-passkey';
import { decodeHistoryKeyBlob, encodeHistoryKeyBlob } from './history-key-blob';
import { normalizeCredentialId, rememberKnownPasskey } from './known-passkeys';
import { errorCode } from './api-errors';
import { deviceRevokedSignsOut } from './chat-refusals';
import {
  decryptV2,
  deviceTargetId,
  encryptV2,
  historyTargetId,
  isV2Envelope,
  openV2,
  parseV2Envelope,
  sealV2,
  type OpenedV2,
  type WireRecipient,
  type WireTarget,
} from './chat-wire-v2';
import { frankMessage, type FrankingMaterial } from './message-franking';
import {
  assertBundleMatchesRegistry,
  derivePublicKeySpki,
  fingerprintPublicKey,
  type RecoveryBundle,
} from './key-recovery';

/**
 * End-to-end message encryption for a match conversation.
 *
 * There is exactly ONE wire format: version 2, the multi-device envelope in chat-wire-v2.ts. Wire v1
 * — a single long-lived ECDH identity key per user, distributed through an X3DH-style pre-key server —
 * has been removed entirely, along with the pre-key endpoints that served it. It bound a conversation
 * to the one device that generated the key, which is precisely the limitation v2 exists to fix, and
 * keeping a second format alive meant every send had to decide which one to use and every receive had
 * to accept either. A v1 envelope now fails with an explicit unsupported-version error rather than
 * being decrypted by a fallback path nobody exercises.
 *
 * How v2 works here:
 *  - Each device owns its own non-extractable P-256 ECDH "device key", registered with the server
 *    (`POST /chat/devices`) under a random `deviceId`. A message is encrypted once with a random
 *    AES-256 content key, and that content key is wrapped separately for every registered device of
 *    BOTH members plus each member's account-history key. Every device registered at send time can
 *    therefore read the message immediately, with no transfer and no network round-trip.
 *  - Messages sent BEFORE a device existed cannot be wrapped to it — nothing can retroactively add a
 *    wrap to stored ciphertext. Reading those requires the account-history private key, which is the
 *    only thing this module ever moves between devices. It is never derived from `userId`, the Cognito
 *    subject, tokens, or any other backend-known value.
 *  - The account-history key is versioned as an EPOCH, and an epoch carries several independently
 *    encrypted copies of its private half ("wraps"), each openable by one unlock method: platform
 *    escrow or a specific device's key. A passkey can also hold the key itself (largeBlob); the
 *    server then keeps only a PASSKEY_BLOB record saying so. Registration claims nothing; an
 *    epoch is established through an endpoint that REQUIRES a wrap set in the same call, so an account
 *    can never hold a history key that nothing can unlock.
 *  - A device without a wrap is not in a dead end. `unlockHistoryKey` walks the ladder — a device wrap
 *    sealed to it, then the key stored in a passkey — and `resetHistoryKey` is the floor when every rung fails. QR transfer
 *    (see key-recovery.ts, `exportRecoveryBundle` / `importRecoveryBundle`) is the manual fallback, no
 *    longer the mechanism. Every path that obtains the key also PUBLISHES a wrap for the device that
 *    obtained it, so the holder set grows and the account becomes progressively harder to strand.
 *
 * Historical note, because it explains several names here: the key used to be claimed at registration
 * first-write-wins. That left one winner holding the only copy and every later device permanently
 * "future-only" — able to wrap new messages to history but never to read it — with the account
 * depending forever on that one device surviving. Both the claim and the `future-only` state are gone.
 *
 * Consequences of v1's removal that callers must respect:
 *  - Device registration is REQUIRED, not best-effort. With no fallback format, a device that failed
 *    to register cannot send or read anything, so `initialize` propagates registration failures
 *    instead of warning and continuing.
 *  - Sending to a peer with no usable v2 device now THROWS. Previously such a peer got a v1 message;
 *    silently producing something unreadable is worse than refusing.
 *  - Reading a peer's device registry (`ensureSession`) is what initializes the conversation
 *    server-side. Claiming a pre-key bundle used to write the ChatTable TAIL marker that authorizes
 *    `getMessages`/`sendMessage`; the registry read now does it, so its failure is fatal to the
 *    conversation rather than cosmetic.
 *
 * Key storage in this browser (OneHookBackend docs/history-restore-plan.md §5.12):
 *  - The DEVICE key is generated non-extractable. It is per-device and must never move.
 *  - The ACCOUNT-HISTORY key is kept as a NON-extractable key object, used to read messages, plus its
 *    PKCS#8 bytes encrypted with a per-browser non-extractable AES-GCM storage key. The bytes are
 *    decrypted into memory only when another place needs the key (a passkey, the QR transfer, a device
 *    copy), by one helper (`withHistoryKeyBytes`), and the buffer is overwritten afterwards.
 *  - This stops copying the key from the developer tools or exporting it from the console. Code running
 *    in this page can still use it.
 *
 * Security properties:
 *  - The server stores only ciphertext and public keys; it never sees plaintext.
 *  - AES-GCM is authenticated and the message AAD binds ciphertext to its matchId, so ciphertext
 *    cannot be replayed into a different conversation.
 *  - There is NO forward secrecy: the account-history key is long-lived, which is the deliberate
 *    tradeoff that enables multi-device history recovery.
 *  - Peer keys come from the server, so a malicious server could substitute keys. Detecting that
 *    requires out-of-band verification (safety numbers), which this client does not yet offer.
 *    History recovery is the exception: it verifies the transferred private key against the
 *    registry's canonical public key and shows the user a 6-digit code to compare across devices.
 *
 * Every failure path throws. Nothing here degrades to plaintext, and no branch returns an
 * unencrypted message as if it had been protected.
 */

const DB_NAME = 'onehook-e2ee';
// v4: the history key is stored non-extractable and encrypted (see `browser-keys`). No migration:
// only new accounts use it.
const DB_VERSION = 4;
const STORE_NAME = 'identity-keys';
/** Per-browser keys, not tied to an account: the storage key that encrypts history keys. */
const BROWSER_KEY_STORE = 'browser-keys';
const STORAGE_KEY_ID = 'history-storage-v1';
const MAX_ENVELOPE_VERSION = 2;
const PLATFORM = 'WEB';

/**
 * Whether this device can read message history.
 *
 * Deliberately BINARY. The old model had a third state, `future-only`, for a device that knew the
 * history public key but had lost the registration race and could therefore never read history without
 * a device-to-device transfer. That state no longer exists: a device either holds a wrap for the active
 * epoch or it does not yet, and if it does not, the unlock ladder (platform escrow, a passkey, a
 * device wrap, QR) is how it gets one. Keeping a `future-only` label would tell users a
 * limitation is permanent when it is usually one biometric prompt away from being resolved.
 */
export type HistoryKeyStatus = 'holding' | 'not-yet';

interface StoredIdentity {
  userId: string;
  // This device's v2 identity. Non-extractable and never transferred.
  deviceId?: string;
  devicePrivateKey?: CryptoKey;
  devicePublicKey?: CryptoKey;
  // Account-history key. `historyPublicKey` is enough to wrap NEW messages to history, which every
  // registered device can do. `historyPrivateKey` is present only once this device has unlocked a wrap
  // for the active epoch, and is what lets it READ older messages.
  historyKeyId?: string;
  historyPrivateKey?: CryptoKey;
  historyPublicKey?: CryptoKey;
  /**
   * Epoch of the history key this device holds. An epoch is a distinct history key with its own set
   * of encrypted copies ("wraps"), so a stranded key can be replaced without stranding the account
   * forever — see OneHookBackend/docs/account-key-recovery.md.
   */
  historyEpoch?: number;
  /**
   * PKCS#8 of the history private key, encrypted with this browser's storage key, so this device can
   * hand it to another place later (a device copy, a passkey, the QR transfer). Opened only by
   * `withHistoryKeyBytes`.
   */
  historyKeySealed?: SealedHistoryKey;
  /**
   * The epoch for which this browser last SAW (`GET /chat/history`) or UPLOADED its own `DEVICE` wrap on the
   * server. A sign-out that can no longer ask the server (the sign-in already ended: a forced sign-out, the
   * `SIGNED_OUT` notice) drops the history key only when this equals {@link historyEpoch}: the server still
   * holds this device's copy, so signing in again unwraps it. Never drops the only copy otherwise.
   */
  deviceWrapConfirmedEpoch?: number;
}

/** The history key's PKCS#8 bytes, AES-256-GCM encrypted with the per-browser storage key. */
export interface SealedHistoryKey {
  iv: Uint8Array;
  data: Uint8Array;
}

export interface DeviceSummary {
  deviceId: string;
  platform: string;
  displayName?: string;
  maxEnvelopeVersion: number;
  createdAt?: number;
  lastSeenAt?: number;
  revoked?: boolean;
  isCurrentDevice: boolean;
}

export interface DeviceOverview {
  devices: DeviceSummary[];
  currentDeviceId?: string;
  historyStatus: HistoryKeyStatus;
  historyKeyId?: string;
}

/**
 * What this device needs in order to take part in a history-key recovery: its registry identity and
 * the long-term device key that authenticates (source) or receives (target) a transfer.
 */
export interface RecoveryIdentity {
  deviceId: string;
  /** Base64 SPKI of this device's registered public key. */
  devicePublicKey: string;
  /** SHA-256 fingerprint (hex) of the above — bound into every transfer envelope. */
  fingerprint: string;
  devicePrivateKey: CryptoKey;
  /** True when this device holds the account-history private key and can act as a transfer source. */
  holdsHistoryKey: boolean;
}

function subtle(): SubtleCrypto {
  const api = globalThis.crypto?.subtle;
  if (!api) {
    throw new Error(
      'Message encryption is unavailable: this browser has no Web Crypto API (a secure HTTPS context is required).'
    );
  }
  return api;
}

function randomId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Message encryption is unavailable: this browser has no IndexedDB.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'userId' });
      }
      if (!db.objectStoreNames.contains(BROWSER_KEY_STORE)) {
        db.createObjectStore(BROWSER_KEY_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the key store.'));
  });
}

function readIdentity(db: IDBDatabase, userId: string): Promise<StoredIdentity | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(userId);
    request.onsuccess = () => resolve(request.result as StoredIdentity | undefined);
    request.onerror = () => reject(request.error ?? new Error('Could not read the identity key.'));
  });
}

interface KeyRecords {
  [STORE_NAME]: StoredIdentity;
  [BROWSER_KEY_STORE]: { id: string; key: CryptoKey };
}

/**
 * IndexedDB serializes overlapping read/write transactions even across tabs without Web Locks.
 * Do any key generation first. The callback must issue its writes synchronously while the
 * transaction is active, and callers only see the result once those writes commit.
 */
function updateKeyRecord<K extends keyof KeyRecords, T>(
  db: IDBDatabase,
  name: K,
  id: string,
  update: (store: IDBObjectStore, stored: KeyRecords[K] | undefined) => T
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, 'readwrite');
    const store = tx.objectStore(name);
    const request = store.get(id);
    let result: T;
    request.onsuccess = () => {
      try {
        result = update(store, request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('Could not update the key store.'));
  });
}

function writeIdentity(db: IDBDatabase, identity: StoredIdentity): Promise<void> {
  return updateKeyRecord(db, STORE_NAME, identity.userId, (store, stored) => {
    // A late history-key update must never restore a removed device or replace a newer one.
    if (!stored || stored.deviceId !== identity.deviceId) {
      throw new Error('The device changed while updating its message keys.');
    }
    store.put(identity);
  });
}

// ── The per-browser storage key and the locked history key ──────────────────────────────────────

let storageKeyLoad: Promise<CryptoKey> | null = null;

/** This browser's AES-GCM storage key, created once. Non-extractable. */
function historyStorageKey(): Promise<CryptoKey> {
  if (!storageKeyLoad) {
    storageKeyLoad = withNamedLock('onehook-e2ee-storage-key', async () => {
      const db = await openDatabase();
      const existing = await new Promise<{ id: string; key: CryptoKey } | undefined>((resolve, reject) => {
        const get = db.transaction(BROWSER_KEY_STORE, 'readonly').objectStore(BROWSER_KEY_STORE).get(STORAGE_KEY_ID);
        get.onsuccess = () => resolve(get.result as { id: string; key: CryptoKey } | undefined);
        get.onerror = () => reject(get.error ?? new Error('Could not read the storage key.'));
      });
      if (existing?.key) return existing.key;
      const key = (await subtle().generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])) as CryptoKey;
      return updateKeyRecord(db, BROWSER_KEY_STORE, STORAGE_KEY_ID, (store, stored) => {
        if (stored?.key) return stored.key;
        store.put({ id: STORAGE_KEY_ID, key });
        return key;
      });
    }).catch((error) => {
      storageKeyLoad = null;
      throw error;
    });
  }
  return storageKeyLoad;
}

/** Binds a sealed history key to its account and key id. */
function storageAad(userId: string, keyId: string): ArrayBuffer {
  return new TextEncoder().encode(`onehook-history-key-storage-v1\u0000${userId}\u0000${keyId}`) as unknown as ArrayBuffer;
}

/**
 * What this browser stores for a history key: a non-extractable key object for reading messages, and
 * the PKCS#8 bytes encrypted with the storage key. The caller's `pkcs8` buffer is left as it is.
 */
export async function lockHistoryKey(
  userId: string,
  keyId: string,
  pkcs8: Uint8Array
): Promise<{ privateKey: CryptoKey; sealed: SealedHistoryKey }> {
  const privateKey = await subtle().importKey(
    'pkcs8',
    pkcs8 as unknown as ArrayBuffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveKey', 'deriveBits']
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer, additionalData: storageAad(userId, keyId) },
      await historyStorageKey(),
      pkcs8 as unknown as ArrayBuffer
    )
  );
  return { privateKey, sealed: { iv, data } };
}

async function unlockSealedHistoryKey(userId: string, keyId: string, sealed: SealedHistoryKey): Promise<Uint8Array> {
  return new Uint8Array(
    await subtle().decrypt(
      { name: 'AES-GCM', iv: sealed.iv as unknown as ArrayBuffer, additionalData: storageAad(userId, keyId) },
      await historyStorageKey(),
      sealed.data as unknown as ArrayBuffer
    )
  );
}

/**
 * Generates a P-256 ECDH key pair.
 *
 * @param extractable pass `true` only for keys history recovery must be able to hand to another
 *        device (the account-history key and the wire-v1 identity key). Device keys stay `false`.
 */
async function generateKeyPair(extractable = false): Promise<CryptoKeyPair> {
  return subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, extractable, [
    'deriveKey',
    'deriveBits',
  ]) as Promise<CryptoKeyPair>;
}

async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toBase64(await subtle().exportKey('spki', key));
}

async function importEcdhPublicKey(spkiBase64: string): Promise<CryptoKey> {
  return subtle().importKey(
    'spki',
    fromBase64(spkiBase64) as unknown as ArrayBuffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
}

/**
 * One identity load per user per page, shared by every `ChatEncryptionManager`.
 *
 * Many components build their own manager (the chat hook, the history-unlock hook, the recovery
 * hooks, calls). On a browser with no stored record, each used to generate its own device key and
 * random deviceId at the same time; only the last IndexedDB write survived, but every instance
 * registered its deviceId, leaving orphaned devices with no private key anywhere. Sharing the load
 * avoids duplicate work on the page. IndexedDB decides which identity all tabs use.
 */
const sharedIdentityLoads = new Map<string, Promise<StoredIdentity>>();

const pageLocks = new Map<string, Promise<unknown>>();

async function withIdentityLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  return withNamedLock(`onehook-e2ee-identity:${userId}`, task);
}

async function withNamedLock<T>(name: string, task: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks?.request) return locks.request(name, task) as Promise<T>;

  // Queue only tasks for the same name on this page. A failed task rejects its own caller
  // but must still release the queue for the next attempt.
  const previous = pageLocks.get(name) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(task);
  pageLocks.set(name, current);
  try {
    return await current;
  } finally {
    if (pageLocks.get(name) === current) pageLocks.delete(name);
  }
}

/**
 * Forgets every cached identity. Called on sign-out, so the next session re-reads IndexedDB instead
 * of reusing in-memory key material from the previous one.
 */
export function resetSharedEncryptionState(): void {
  sharedIdentityLoads.clear();
  storageKeyLoad = null;
  revokedHandled.clear();
}

/**
 * What this browser says after it was removed from the account (Remove, Remove all other devices): its
 * message keys are already deleted (OneHookBackend docs/history-restore-plan.md 5.13).
 */
export const DEVICE_REMOVED_MESSAGE =
  'This device was removed from your account and its message keys were deleted. Sign in again and restore your messages with your passkey or a QR code.';

/** Thrown when the backend refuses to register this device because it was removed from the account. */
export class DeviceRevokedError extends Error {
  constructor() {
    super(DEVICE_REMOVED_MESSAGE);
    this.name = 'DeviceRevokedError';
  }
}

type DeviceRevokedListener = (userId: string) => void;
const deviceRevokedListeners = new Set<DeviceRevokedListener>();
/** Accounts whose removal this page already reported, so many managers report it once. */
const revokedHandled = new Set<string>();

/** Called once when this browser learns it was removed (after its keys for that account are deleted). */
export function onDeviceRevoked(listener: DeviceRevokedListener): () => void {
  deviceRevokedListeners.add(listener);
  return () => deviceRevokedListeners.delete(listener);
}

/** This browser's chat device id for the account, or null when it has none (never creates one). */
export async function thisBrowserDeviceId(userId: string): Promise<string | null> {
  if (!userId) return null;
  try {
    const db = await openDatabase();
    const stored = await readIdentity(db, userId);
    return stored?.deviceId ?? null;
  } catch {
    return null;
  }
}

/**
 * This browser was removed from the account (registration answered DEVICE_REVOKED, or a live
 * DEVICE_REMOVED notification named this device): deletes its keys for the account and tells the app
 * once ({@link onDeviceRevoked}), which signs out and says why.
 */
export async function handleThisDeviceRemoved(userId: string): Promise<void> {
  const first = !revokedHandled.has(userId);
  revokedHandled.add(userId);
  try {
    await deleteLocalKeys(userId);
  } catch {
    /* the sign-out still happens */
  }
  if (first) for (const listener of deviceRevokedListeners) listener(userId);
}

/**
 * A Chat refusal `DEVICE_REVOKED` from any route but RegisterDevice (lib/chat-refusals.ts): handled like
 * the refused registration. `signOut: false` (the member signed in again after the removal): this
 * browser's keys for the account are deleted and the next registration makes a new device, with no
 * sign-out. Otherwise {@link handleThisDeviceRemoved}.
 */
export async function handleChatDeviceRevoked(userId: string, err: unknown): Promise<void> {
  if (!userId) return;
  if (deviceRevokedSignsOut(err)) {
    await handleThisDeviceRemoved(userId);
    return;
  }
  const deviceId = await thisBrowserDeviceId(userId);
  if (deviceId) await deleteLocalKeys(userId, deviceId).catch(() => undefined);
}

/**
 * Remove this account's local device and history keys. When retrying a revoked registration,
 * only delete the rejected device. Another tab may already have stored its replacement.
 */
export async function deleteLocalKeys(userId: string, expectedDeviceId?: string): Promise<void> {
  const cached = sharedIdentityLoads.get(userId);
  await withIdentityLock(userId, async () => {
    const db = await openDatabase();
    await updateKeyRecord(db, STORE_NAME, userId, (store, stored) => {
      if (expectedDeviceId === undefined || stored?.deviceId === expectedDeviceId) store.delete(userId);
    });
    if (sharedIdentityLoads.get(userId) === cached) sharedIdentityLoads.delete(userId);
  });
}

/**
 * "Also remove this device's message keys" at sign-out: removes this device from the account (the
 * backend also deletes its copies of the history key), then deletes this account's keys here. The
 * revoke is best effort and bounded; the local keys are deleted either way.
 */
export async function removeThisDeviceKeys(userId: string, timeoutMs = 4000): Promise<void> {
  if (!userId) return;
  try {
    const db = await openDatabase();
    const stored = await readIdentity(db, userId);
    if (stored?.deviceId) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        ChatApi.revokeDevice(stored.deviceId).catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
      clearTimeout(timer);
    }
  } finally {
    await deleteLocalKeys(userId);
    resetSharedEncryptionState();
  }
}

/**
 * Prepares this browser for sign-out without stranding the account.
 *
 * Signing out removes the account-history PRIVATE key from this browser (both the CryptoKey and its
 * raw PKCS#8 bytes), so someone else using the same browser profile cannot read it from IndexedDB.
 * The device key stays: it is non-extractable, so its bytes cannot be read, and it is what lets the
 * next sign-in re-open history silently through this device's own DEVICE wrap.
 *
 * The key is dropped ONLY once a DEVICE wrap for this device is confirmed on the active epoch (one is
 * published first if missing). If that cannot be confirmed — offline, an expired session, or a legacy
 * key that cannot be re-wrapped — the key is kept, because it might be the account's only copy.
 *
 * Never throws and never takes longer than `timeoutMs`; sign-out must not hang on the network.
 */
export async function secureHistoryKeyForSignOut(userId: string, timeoutMs = 4000): Promise<void> {
  if (!userId) return;
  try {
    const manager = new ChatEncryptionManager(userId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'unreachable'>((resolve) => {
      timer = setTimeout(() => resolve('unreachable'), timeoutMs);
    });
    // `false`: the server answered and this device has no copy there (or none can be made): keep the key.
    // 'unreachable': the server could not be asked (offline, timed out, or this sign-in already ended:
    // a forced sign-out or the SIGNED_OUT notice). Then the last confirmation decides.
    const outcome: boolean | 'unreachable' = await Promise.race([
      manager.ensureRecoverableOnThisDevice().catch(() => 'unreachable' as const),
      timeout,
    ]);
    clearTimeout(timer);
    if (outcome === true || (outcome === 'unreachable' && (await deviceWrapConfirmedForHeldKey(userId)))) {
      await manager.dropLocalHistoryKey();
    }
  } catch {
    /* keep the key: never destroy what may be the only copy */
  } finally {
    resetSharedEncryptionState();
  }
}

/**
 * Whether this browser last confirmed its own `DEVICE` wrap on the server for the very epoch of the history
 * key it holds (`deviceWrapConfirmedEpoch`). False when it holds no history key or never confirmed one.
 */
export async function deviceWrapConfirmedForHeldKey(userId: string): Promise<boolean> {
  try {
    const stored = await readIdentity(await openDatabase(), userId);
    if (!stored || (!stored.historyKeySealed && !stored.historyPrivateKey)) return false;
    return (
      typeof stored.deviceWrapConfirmedEpoch === 'number' &&
      typeof stored.historyEpoch === 'number' &&
      stored.deviceWrapConfirmedEpoch === stored.historyEpoch
    );
  } catch {
    return false;
  }
}

export { normalizeCredentialId };

/**
 * Why the last passkey attempt in `unlockHistoryKey` did not restore history, for the restore window to
 * explain before it offers the QR transfer. Null when no passkey was tried or it worked.
 */
export type PasskeyRestoreNote = 'other-account' | 'older-key' | 'not-here' | null;

/** A passkey status record on the server (no key in it). */
export type PasskeyRecordMethod = 'PASSKEY_BLOB' | 'PASSKEY_SIGNIN_ONLY';
export interface PasskeyRecord {
  epoch: number;
  method: PasskeyRecordMethod;
  /** Passkey credential id, base64url without padding. */
  wrapId: string;
}

const isPasskeyRecord = (w: { method: string }): boolean =>
  w.method === 'PASSKEY_BLOB' || w.method === 'PASSKEY_SIGNIN_ONLY';

function isUsableV2Device(device: DeviceRecord): boolean {
  return !device.revoked && device.maxEnvelopeVersion >= 2 && Boolean(device.publicKey);
}

export class ChatEncryptionManager {
  private readonly userId: string;
  private identity: Promise<StoredIdentity> | null = null;
  private registration: Promise<void> | null = null;
  private readonly peerRegistries = new Map<string, Promise<DeviceRegistry>>();
  private selfRegistry: Promise<DeviceRegistry> | null = null;
  /**
   * Cached account history-key state.
   *
   * Epochs and wraps are ACCOUNT-level and change almost never — a new match does not touch them — but
   * a fresh manager is created per chat view, and both `ensureHistoryEpoch()` and `historyHorizon()`
   * read this. Without a cache, opening one conversation cost two `GET /chat/history` calls and opening
   * five cost ten, all for data that had not changed. Invalidated on every write.
   */
  private historyState: Promise<HistoryState> | null = null;

  constructor(userId: string) {
    if (!userId) throw new Error('A userId is required to encrypt messages.');
    this.userId = userId;
  }

  /**
   * Loads (or creates and migrates) this device's identity and registers it for wire v2, proposing an
   * account-history key on first run. Safe to call repeatedly.
   *
   * Registration failures PROPAGATE. With v1 gone there is no fallback format, so an unregistered
   * device cannot send or read anything — reporting that immediately is far better than letting the
   * user type into a conversation that will refuse every message.
   */
  async initialize(): Promise<void> {
    await this.ensureDeviceRegistered();
    // Publish epoch 1 with a wrap for this device if the account has no epoch yet. Best effort: chat
    // must still work if this fails, and the next sign-in retries. Without it the race winner would
    // remain the account's ONLY holder, which is the failure the epoch model exists to remove.
    try {
      await this.ensureHistoryEpoch();
    } catch {
      /* non-fatal: messaging does not depend on the epoch record existing yet */
    }
  }

  /**
   * Establishes the E2E session for a match by reading the peer's device registry.
   *
   * This is not merely a cache warm-up: the registry read is what initializes the conversation
   * server-side. It is the first authenticated, match-verified call both peers make, so the backend
   * writes the ChatTable TAIL marker there (previously a side effect of claiming a pre-key bundle),
   * and every `getMessages`/`sendMessage` is authorized against that marker. Failures therefore
   * propagate — swallowing them would leave the caller reading an empty, unauthorized conversation.
   */
  async ensureSession(peerId: string, matchId: string): Promise<void> {
    await this.peerRegistry(peerId, matchId);
  }

  /**
   * Encrypts one message for a peer inside a match.
   *
   * @throws if the peer has no usable v2 device. With v1 removed there is nothing to fall back to,
   *         and producing a message no one can open would be worse than refusing to send.
   */
  async encryptMessage(peerId: string, matchId: string, plaintext: string): Promise<string> {
    if (!peerId) throw new Error('A peer id is required to encrypt a message.');
    if (!matchId) throw new Error('A matchId is required to encrypt a message.');

    const targets = await this.collectV2Targets(peerId, matchId);
    if (!targets.length) {
      // Reached only when the registry read SUCCEEDED and reported no usable device; network,
      // authentication and server failures propagate from collectV2Targets instead.
      throw new Error(
        'This person has no device set up for encrypted chat yet, so your message cannot be delivered securely.'
      );
    }
    return encryptV2(plaintext, matchId, targets);
  }

  /**
   * Encrypts one CHAT MESSAGE and franks it (OneHookBackend/docs/message-franking.md §4): the
   * plaintext's exact UTF-8 bytes are sealed with a fresh content key, and the commitment is computed
   * from that content key, this user as the sender, the matchId and the same bytes. `sendMessage` must
   * carry `commitment`; `franking` is what this device keeps so it can certify its own message later.
   * A live-location update is sealed and franked the same way (§6a): `publishLiveLocation(commitment)`.
   *
   * `options.contentKey` is for the shared test vectors only (see `sealV2`).
   *
   * @throws like {@link encryptMessage}.
   */
  async sealMessage(
    peerId: string,
    matchId: string,
    plaintext: string,
    options: { contentKey?: Uint8Array } = {}
  ): Promise<{ ciphertext: string; commitment: string; franking: FrankingMaterial }> {
    if (!peerId) throw new Error('A peer id is required to encrypt a message.');
    if (!matchId) throw new Error('A matchId is required to encrypt a message.');

    const targets = await this.collectV2Targets(peerId, matchId);
    if (!targets.length) {
      throw new Error(
        'This person has no device set up for encrypted chat yet, so your message cannot be delivered securely.'
      );
    }
    const sealed = await sealV2(new TextEncoder().encode(plaintext), matchId, targets, options);
    const { commitment, franking } = await frankMessage(sealed.contentKey, matchId, this.userId, sealed.plaintext);
    return { ciphertext: sealed.envelope, commitment, franking };
  }

  /**
   * Opens one message from a match to its exact plaintext BYTES and content key (for message franking:
   * see `openInboundMessage` in chat-inbound.ts). Same errors as {@link decryptMessage}.
   */
  async openMessage(matchId: string, ciphertext: string): Promise<OpenedV2> {
    if (!isV2Envelope(ciphertext)) {
      throw new Error('This message uses an old encryption format that is no longer supported.');
    }
    parseV2Envelope(ciphertext);
    const recipients = await this.v2Recipients();
    return openV2(ciphertext, matchId, recipients);
  }

  /**
   * Decrypts one message from a match.
   *
   * The peer's identity is irrelevant here — a v2 envelope carries its own wrapped content key — so a
   * message can be opened before the peer's profile has even loaded.
   *
   * @throws `UndecryptableMessageError` when the envelope is intact but wrapped to keys this device
   *         does not hold (history predating this device — recoverable via key recovery), and a plain
   *         error for a malformed envelope or a retired format such as a wire-v1 envelope.
   */
  async decryptMessage(matchId: string, ciphertext: string): Promise<string> {
    if (!isV2Envelope(ciphertext)) {
      // Almost certainly a wire-v1 envelope. Say so plainly: history recovery cannot help, because
      // this build has no v1 code left to decrypt it with.
      throw new Error('This message uses an old encryption format that is no longer supported.');
    }
    // Validate the envelope before opening the key store, so junk is reported as malformed rather
    // than as whatever the key store happens to fail on first.
    parseV2Envelope(ciphertext);
    const recipients = await this.v2Recipients();
    return decryptV2(ciphertext, matchId, recipients);
  }

  // ── Call signalling (voice/video, see lib/call-signal.ts) ──────────────────────────────────────
  //
  // A call's SDP / ICE payloads ride the SAME wire v2 envelope as chat messages, with the same
  // `matchId` AAD — the only difference is the `0x02` plaintext frame the caller builds (chat text is
  // unframed, attachments are `0x01`). These three methods are the call feature's ONLY crypto: they
  // reuse `encryptV2` / `decryptV2` unchanged and invent nothing new.
  //
  // Call signals are EPHEMERAL and DEVICE-ONLY. Unlike a chat message they are never wrapped to an
  // account-history key (there is nothing to recover on a new device — a finished call's SDP is
  // meaningless), and the caller does NOT seal to its own devices either: a signal is only ever meant
  // for the single peer it is routed to. This keeps the wrap set minimal and the blast radius tight.

  /** This device's registry id, needed as `fromDeviceId` / to recognise signals addressed to it. */
  async callDeviceId(): Promise<string> {
    const identity = await this.loadIdentity();
    if (!identity.deviceId) {
      throw new Error('This device is not registered for encrypted chat yet.');
    }
    return identity.deviceId;
  }

  /**
   * Seals a framed call signal to EVERY usable device of the peer — used for the offer, because any
   * of the callee's devices may answer. No self devices and no history key are included.
   *
   * @throws if the peer has no usable v2 device, the same contract as {@link encryptMessage}.
   */
  async sealCallSignalToPeer(peerId: string, matchId: string, plaintext: string): Promise<string> {
    if (!peerId) throw new Error('A peer id is required to seal a call signal.');
    if (!matchId) throw new Error('A matchId is required to seal a call signal.');
    const registry = await this.peerRegistry(peerId, matchId);
    const targets: WireTarget[] = (registry.devices ?? [])
      .filter(isUsableV2Device)
      .map((device) => ({ id: deviceTargetId(device.deviceId), publicKey: device.publicKey }));
    if (!targets.length) {
      throw new Error('This person has no device set up for encrypted calling yet.');
    }
    return encryptV2(plaintext, matchId, targets);
  }

  /**
   * Seals a framed call signal to EXACTLY ONE peer device — used for the answer and every later ICE /
   * restart signal, which are addressed to the one device that is handling the call (the caller's
   * `callerDeviceId` or the callee's `answeredByDeviceId`).
   *
   * @throws if that device is not present or usable in the peer's current registry.
   */
  async sealCallSignalToDevice(
    peerId: string,
    matchId: string,
    deviceId: string,
    plaintext: string
  ): Promise<string> {
    if (!peerId) throw new Error('A peer id is required to seal a call signal.');
    if (!matchId) throw new Error('A matchId is required to seal a call signal.');
    if (!deviceId) throw new Error('A device id is required to seal a call signal.');
    const registry = await this.peerRegistry(peerId, matchId);
    const device = (registry.devices ?? []).find((entry) => entry.deviceId === deviceId);
    if (!device || !isUsableV2Device(device)) {
      throw new Error('That device is no longer available for this call.');
    }
    return encryptV2(plaintext, matchId, [
      { id: deviceTargetId(device.deviceId), publicKey: device.publicKey },
    ]);
  }

  /**
   * Opens a call signal sealed to THIS device. Call signals are only ever wrapped to a device key, so
   * decryption uses this device's device key alone — the account-history key is deliberately not
   * tried (a call signal is never wrapped to it).
   *
   * @throws if this device is unregistered, or the envelope was not sealed to this device.
   */
  async openCallSignal(matchId: string, ciphertext: string): Promise<string> {
    if (!isV2Envelope(ciphertext)) {
      throw new Error('This call signal uses an unsupported encryption format.');
    }
    parseV2Envelope(ciphertext);
    const identity = await this.loadIdentity();
    if (!identity.deviceId || !identity.devicePrivateKey) {
      throw new Error('This device is not registered for encrypted chat yet.');
    }
    return decryptV2(ciphertext, matchId, [
      { id: deviceTargetId(identity.deviceId), privateKey: identity.devicePrivateKey },
    ]);
  }

  // ── Device management (for the account settings UI) ────────────────────────────────────────────

  /** Returns the caller's registered devices and account-history status. */
  async getDeviceOverview(): Promise<DeviceOverview> {
    const identity = await this.loadIdentity();
    const registry = await this.selfRegistryFresh();
    // Holding the PRIVATE key is the only thing that decides this. Knowing the public key means only
    // that this device can wrap NEW messages to history, which every registered device can do.
    const historyStatus: HistoryKeyStatus = identity.historyPrivateKey ? 'holding' : 'not-yet';
    return {
      currentDeviceId: identity.deviceId,
      historyStatus,
      historyKeyId: identity.historyKeyId,
      devices: (registry.devices ?? []).map((device) => ({
        deviceId: device.deviceId,
        platform: device.platform,
        displayName: device.displayName,
        maxEnvelopeVersion: device.maxEnvelopeVersion,
        createdAt: device.createdAt,
        lastSeenAt: device.lastSeenAt,
        revoked: device.revoked,
        isCurrentDevice: device.deviceId === identity.deviceId,
      })),
    };
  }

  /** Revokes a device from the caller's registry and refreshes the cached self registry. */
  async revokeDevice(deviceId: string): Promise<void> {
    if (!deviceId) throw new Error('A deviceId is required to revoke a device.');
    await ChatApi.revokeDevice(deviceId);
    this.selfRegistry = null;
  }

  // ── History-key recovery (see key-recovery.ts for the protocol) ────────────────────────────────

  /** True when this device can already read history-wrapped messages. */
  async holdsHistoryKey(): Promise<boolean> {
    const identity = await this.loadIdentity();
    return Boolean(identity.historyKeyId && identity.historyPrivateKey);
  }

  /**
   * This device's recovery identity: registry id, registered public key, its fingerprint, and the
   * long-term private key used to authenticate (as source) or receive (as target) a transfer.
   */
  async recoveryIdentity(): Promise<RecoveryIdentity> {
    const identity = await this.loadIdentity();
    if (!identity.deviceId || !identity.devicePrivateKey || !identity.devicePublicKey) {
      throw new Error('This device is not registered for encrypted chat yet.');
    }
    const devicePublicKey = await exportPublicKey(identity.devicePublicKey);
    return {
      deviceId: identity.deviceId,
      devicePublicKey,
      fingerprint: await fingerprintPublicKey(devicePublicKey),
      devicePrivateKey: identity.devicePrivateKey,
      holdsHistoryKey: Boolean(identity.historyKeyId && identity.historyPrivateKey),
    };
  }

  /** Registered public key of one of the caller's own devices, read fresh from the registry. */
  async lookupOwnDevicePublicKey(deviceId: string): Promise<string> {
    const registry = await ChatApi.getSelfDevices();
    this.selfRegistry = Promise.resolve(registry);
    const device = (registry.devices ?? []).find((entry) => entry.deviceId === deviceId);
    if (!device?.publicKey) {
      throw new Error('That device is no longer registered on your account.');
    }
    return device.publicKey;
  }

  /**
   * Collects the key material a SOURCE device transfers to a new device. Called only after the human
   * has confirmed the request on this device. The returned bytes are a copy the caller seals at once.
   *
   * @throws if this device does not hold the history key.
   */
  async exportRecoveryBundle(): Promise<RecoveryBundle> {
    const identity = await this.loadIdentity();
    if (!identity.historyKeyId || !identity.historyPrivateKey || !identity.historyKeySealed) {
      throw new Error('This device does not hold your history key, so it cannot restore history.');
    }
    const historyKeyId = identity.historyKeyId;
    return this.withHistoryKeyBytes(async (pkcs8) => ({ historyKeyId, historyPrivateKey: pkcs8.slice() }));
  }

  /**
   * Adopts a bundle scanned from a source device, then clears the caches so the next read decrypts
   * with the new material.
   *
   * The transferred history key is verified against the registry's canonical account-history key
   * BEFORE anything is persisted: both the logical key id and the derived public key must match. A
   * backend that pointed the client at a key of its own choosing therefore fails here instead of
   * silently installing a key that opens nothing.
   */
  async importRecoveryBundle(bundle: RecoveryBundle): Promise<void> {
    const registry = await ChatApi.getSelfDevices();
    this.selfRegistry = Promise.resolve(registry);
    await assertBundleMatchesRegistry(bundle, registry.accountHistoryKey);
    const canonical = registry.accountHistoryKey!;

    const publicKey = await importEcdhPublicKey(await derivePublicKeySpki(bundle.historyPrivateKey));
    const locked = await lockHistoryKey(this.userId, canonical.keyId, bundle.historyPrivateKey);

    const db = await openDatabase();
    const identity = await this.loadIdentity();
    identity.historyKeyId = canonical.keyId;
    identity.historyPrivateKey = locked.privateKey;
    identity.historyPublicKey = publicKey;
    identity.historyKeySealed = locked.sealed;
    await writeIdentity(db, identity);

    // Force the next decrypt to rebuild its recipient list with the adopted key.
    this.identity = Promise.resolve(identity);

    // A QR transfer should also make this device a HOLDER others can unlock from, not just a reader.
    // Best effort: the key already works locally, so a failed publish must not present the transfer as
    // failed — it only means this device is not yet advertised as a holder.
    try {
      const state = await ChatApi.getHistoryState();
      const epochRecord = state.epochs.find((e) => e.keyId === canonical.keyId);
      if (epochRecord && identity.deviceId && identity.devicePublicKey) {
        identity.historyEpoch = epochRecord.epoch;
        await writeIdentity(db, identity);
        this.identity = Promise.resolve(identity);
        await ChatApi.putHistoryWrap({
          epoch: epochRecord.epoch,
          method: 'DEVICE',
          wrapId: identity.deviceId,
          wrappedKey: await wrapToDeviceKey(
            bundle.historyPrivateKey,
            await exportPublicKey(identity.devicePublicKey),
            {
              userId: this.userId,
              epoch: epochRecord.epoch,
              method: 'DEVICE',
              wrapId: identity.deviceId,
            }
          ),
        });
        this.invalidateHistoryState();
        await this.confirmDeviceWrap(epochRecord.epoch);
      }
    } catch {
      /* retried by ensureHistoryEpoch/unlockHistoryKey on the next sign-in */
    }
  }

  // ── Account history-key epochs and the unlock ladder ───────────────────────────────────────────

  /**
   * Publishes epoch 1 with a wrap for this device, if the account has no epoch yet.
   *
   * Safe to call repeatedly and safe to lose: a losing race returns quietly, because another of the
   * user's devices published the epoch and this device will unlock against that instead.
   *
   * No passkey prompt here: this runs unattended. The sign-up passkey offer (5.2) stores the key in a
   * passkey from a user gesture.
   */
  async ensureHistoryEpoch(): Promise<void> {
    const identity = await this.loadIdentity();
    if (!identity.deviceId || !identity.devicePublicKey) return;

    const state = await this.historyStateFresh();

    if (state.activeEpoch) {
      // An epoch already exists. If this device holds its key, record which epoch that is so later
      // unlock and wrap writes address the right slot. If it does not, `unlockHistoryKey()` owns that.
      const match = state.epochs.find((e) => e.keyId === identity.historyKeyId);
      if (match && identity.historyEpoch !== match.epoch && identity.historyKeySealed) {
        identity.historyEpoch = match.epoch;
        await writeIdentity(await openDatabase(), identity);
        this.identity = Promise.resolve(identity);
      }
      if (this.hasOwnDeviceWrap(state, identity.deviceId)) await this.confirmDeviceWrap(state.activeEpoch);
      return;
    }

    // No epoch yet, so this device creates one. Generated extractable only long enough to read its
    // PKCS#8 bytes; what is stored is non-extractable (lockHistoryKey).
    const pair = await generateKeyPair(true);
    const pkcs8 = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey));
    try {
      const keyId = randomId();

      // The wrap set goes in the SAME call as the epoch: the backend rejects an epoch with no wraps.
      const result = await ChatApi.establishHistoryEpoch({
        epoch: 1,
        expectedEpoch: 0,
        keyId,
        publicKey: await exportPublicKey(pair.publicKey),
        wraps: [
          {
            method: 'DEVICE',
            wrapId: identity.deviceId,
            wrappedKey: await wrapToDeviceKey(pkcs8, await exportPublicKey(identity.devicePublicKey), {
              userId: this.userId,
              epoch: 1,
              method: 'DEVICE',
              wrapId: identity.deviceId,
            }),
          },
        ],
      });

      this.invalidateHistoryState();

      // Another of the user's devices created epoch 1 first: discard the key we generated.
      if (!result.established) return;

      await this.storeHistoryKey(identity, { keyId, epoch: 1, pkcs8, publicKey: pair.publicKey });
      // Epoch 1 was established WITH this device's own DEVICE wrap.
      await this.confirmDeviceWrap(1);
    } finally {
      pkcs8.fill(0);
    }
  }

  /** See `PasskeyRestoreNote`. */
  lastPasskeyNote: PasskeyRestoreNote = null;

  /**
   * The sign-in passkey, when it still holds an OLDER history key (the account was reset since it was
   * stored) and this device now holds the current one: the app offers to update it (one prompt,
   * `storeKeyInPasskey`). Null otherwise. Set by `unlockHistoryKey`.
   */
  passkeyToUpdate: { credentialId: string; epoch: number } | null = null;

  /**
   * Walks the unlock ladder for the active epoch: this device's own key, a device wrap, the key stored
   * in the passkey used to sign in, and finally a passkey prompt limited to the account's restore
   * passkeys (`readPasskey`, only where the member asked to restore). With no restore passkey there is
   * no prompt.
   */
  async unlockHistoryKey(
    readPasskey?: (allowCredentialIds: string[]) => Promise<PasskeyRead | null>
  ): Promise<'already-held' | 'device-wrap' | 'passkey' | 'unavailable'> {
    this.lastPasskeyNote = null;
    this.passkeyToUpdate = null;
    const identity = await this.loadIdentity();
    if (!identity.deviceId || !identity.devicePrivateKey) return 'unavailable';

    const state = await this.historyStateFresh();
    const activeEpoch = state.activeEpoch;
    if (!activeEpoch) return 'unavailable';

    // The passkey used to sign in, with what it returned in that prompt (sign-in-passkey.ts).
    const fromSignIn = takeSignInPasskey();
    if (fromSignIn) rememberKnownPasskey(this.userId, fromSignIn.credentialId);
    const activeKeyId = state.epochs.find((e) => e.epoch === activeEpoch)?.keyId;
    const storedInSignIn = decodeHistoryKeyBlob(fromSignIn?.blob);
    // It holds this account's key from before a reset: worth updating once this device holds the new one.
    const signInPasskeyOutdated =
      Boolean(fromSignIn && storedInSignIn && storedInSignIn.userId === this.userId) &&
      (storedInSignIn!.epoch !== activeEpoch || storedInSignIn!.keyId !== activeKeyId);
    const offerUpdate = () => {
      if (fromSignIn && signInPasskeyOutdated) this.passkeyToUpdate = { credentialId: fromSignIn.credentialId, epoch: activeEpoch };
    };

    if (identity.historyPrivateKey && identity.historyEpoch === activeEpoch) {
      offerUpdate();
      return 'already-held';
    }

    const wraps = state.wraps ?? [];
    const deviceWrap = wraps.find(
      (w) => w.method === 'DEVICE' && w.wrapId === identity.deviceId && w.wrappedKey
    );
    if (deviceWrap?.wrappedKey) {
      const pkcs8 = await unwrapWithDeviceKey(deviceWrap.wrappedKey, identity.devicePrivateKey, {
        userId: this.userId,
        epoch: activeEpoch,
        method: 'DEVICE',
        wrapId: identity.deviceId,
      });
      try {
        await this.adoptHistoryKey(pkcs8, activeEpoch, state);
      } finally {
        pkcs8.fill(0);
      }
      await this.confirmDeviceWrap(activeEpoch);
      offerUpdate();
      return 'device-wrap';
    }

    // No prompt: what the sign-in passkey already returned.
    if (fromSignIn && (await this.restoreFromPasskey(fromSignIn, state, activeEpoch))) {
      return 'passkey';
    }

    if (readPasskey) {
      // Only passkeys that confirmed they hold this epoch's key: never an empty or unrelated picker.
      const restorePasskeys = [
        ...new Set(
          wraps
            .filter((w) => w.method === 'PASSKEY_BLOB' && w.epoch === activeEpoch)
            .map((w) => normalizeCredentialId(w.wrapId))
        ),
      ];
      if (restorePasskeys.length === 0) return 'unavailable';
      this.lastPasskeyNote = null;
      const read = await readPasskey(restorePasskeys);
      if (!read) {
        this.lastPasskeyNote = 'not-here';
        return 'unavailable';
      }
      rememberKnownPasskey(this.userId, read.credentialId);
      if (await this.restoreFromPasskey(read, state, activeEpoch)) return 'passkey';
      if (!this.lastPasskeyNote) this.lastPasskeyNote = 'not-here';
    }
    return 'unavailable';
  }

  /**
   * Restores the active epoch's key from the key stored in a passkey (largeBlob). Sets
   * `lastPasskeyNote` when the passkey holds another account's key or an older one.
   */
  private async restoreFromPasskey(
    read: { credentialId: string; blob?: Uint8Array | null },
    state: HistoryState,
    activeEpoch: number
  ): Promise<boolean> {
    const keyId = state.epochs.find((e) => e.epoch === activeEpoch)?.keyId;
    if (!keyId) return false;

    const stored = decodeHistoryKeyBlob(read.blob);
    if (!stored) return false;
    try {
      if (stored.userId !== this.userId) {
        this.lastPasskeyNote = 'other-account';
        return false;
      }
      if (stored.epoch !== activeEpoch || stored.keyId !== keyId) {
        this.lastPasskeyNote = 'older-key';
        return false;
      }
      try {
        await this.adoptHistoryKey(stored.pkcs8, activeEpoch, state);
        return true;
      } catch {
        return false;
      }
    } finally {
      stored.pkcs8.fill(0);
    }
  }

  /**
   * Stores the history key IN a passkey (largeBlob): one prompt, targeted at `credentialIds` (one id)
   * or a picker limited to them (several ids). Then records the outcome on the server:
   *  - written: `PASSKEY_BLOB` for this epoch, and the passkey's `PASSKEY_SIGNIN_ONLY` record is removed;
   *  - unsupported: `PASSKEY_SIGNIN_ONLY`;
   *  - cancelled / failed: nothing (status "Doesn't restore messages yet").
   * Record writes are best effort; the key is in the passkey either way.
   */
  async storeKeyInPasskey(
    credentialIds: string | readonly string[]
  ): Promise<{ result: PasskeyWriteResult; credentialId: string | null }> {
    const identity = await this.loadIdentity();
    if (!identity.historyKeySealed || !identity.historyEpoch || !identity.historyKeyId) {
      throw new Error('This device does not hold your history key, so it cannot store it in a passkey.');
    }
    const epoch = identity.historyEpoch;
    const keyId = identity.historyKeyId;
    const outcome = await this.withHistoryKeyBytes(async (pkcs8) => {
      const blob = encodeHistoryKeyBlob({ userId: this.userId, epoch, keyId, pkcs8 });
      try {
        return await writePasskey(credentialIds, blob);
      } finally {
        blob.fill(0);
      }
    });
    if (outcome.credentialId) {
      rememberKnownPasskey(this.userId, outcome.credentialId);
      if (outcome.result === 'written') await this.recordPasskeyHoldsKey(outcome.credentialId, epoch);
      else if (outcome.result === 'unsupported') await this.recordPasskeySignInOnly(outcome.credentialId);
    }
    return outcome;
  }

  /** Records that a passkey holds this epoch's key, and drops its "signs in only" record. */
  private async recordPasskeyHoldsKey(credentialId: string, epoch: number): Promise<void> {
    const wrapId = normalizeCredentialId(credentialId);
    try {
      await ChatApi.putHistoryWrap({ epoch, method: 'PASSKEY_BLOB', wrapId });
      const state = await ChatApi.getHistoryState();
      for (const record of (state.wraps ?? []).filter(
        (w) => w.method === 'PASSKEY_SIGNIN_ONLY' && normalizeCredentialId(w.wrapId) === wrapId
      )) {
        await ChatApi.revokeHistoryWrap(record.epoch, 'PASSKEY_SIGNIN_ONLY', record.wrapId).catch(() => undefined);
      }
    } catch {
      /* the key is in the passkey; the status shows it once the record is written */
    } finally {
      this.invalidateHistoryState();
    }
  }

  /** Records that a passkey's provider can't store the key (status "Signs in only"). */
  async recordPasskeySignInOnly(credentialId: string): Promise<void> {
    try {
      const state = await this.historyStateFresh();
      if (!state.activeEpoch) return;
      await ChatApi.putHistoryWrap({
        epoch: state.activeEpoch,
        method: 'PASSKEY_SIGNIN_ONLY',
        wrapId: normalizeCredentialId(credentialId),
      });
    } catch {
      /* status shows "Doesn't restore messages yet" instead */
    } finally {
      this.invalidateHistoryState();
    }
  }

  /**
   * Stores an unlocked history key and publishes a wrap for THIS device.
   *
   * Publishing matters as much as storing: it turns every successful unlock into an additional
   * holder, so the account becomes progressively harder to strand rather than depending forever on
   * whichever method happened to work first.
   */
  private async adoptHistoryKey(
    pkcs8: Uint8Array,
    epoch: number,
    state: HistoryState
  ): Promise<void> {
    const epochRecord = state.epochs.find((e) => e.epoch === epoch);
    if (!epochRecord) {
      throw new Error('The account has no record of that history epoch.');
    }
    const publicKeySpki = await derivePublicKeySpki(pkcs8);
    if (publicKeySpki !== epochRecord.publicKey) {
      // The unwrapped key must be the epoch's key. A mismatch means the wrap and the epoch record
      // disagree, so adopting it would leave this device unable to read anything.
      throw new Error('That recovery key does not match this account’s history key.');
    }

    const identity = await this.loadIdentity();
    await this.storeHistoryKey(identity, {
      keyId: epochRecord.keyId,
      epoch,
      pkcs8,
      publicKey: await importEcdhPublicKey(publicKeySpki),
    });

    // Best effort: the key is already usable locally, so a failed publish must not present the
    // unlock as failed. It only means this device is not yet a holder others can rely on.
    if (identity.deviceId && identity.devicePublicKey) {
      try {
        await ChatApi.putHistoryWrap({
          epoch,
          method: 'DEVICE',
          wrapId: identity.deviceId,
          wrappedKey: await wrapToDeviceKey(
            pkcs8,
            await exportPublicKey(identity.devicePublicKey),
            { userId: this.userId, epoch, method: 'DEVICE', wrapId: identity.deviceId }
          ),
        });
        this.invalidateHistoryState();
        await this.confirmDeviceWrap(epoch);
      } catch {
        /* the next sign-in retries via ensureHistoryEpoch/unlock */
      }
    }
  }

  /** Saves a history key on this device: non-extractable for use, encrypted bytes for handing on. */
  private async storeHistoryKey(
    identity: StoredIdentity,
    key: { keyId: string; epoch: number; pkcs8: Uint8Array; publicKey: CryptoKey }
  ): Promise<void> {
    const locked = await lockHistoryKey(this.userId, key.keyId, key.pkcs8);
    identity.historyKeyId = key.keyId;
    identity.historyEpoch = key.epoch;
    identity.historyPrivateKey = locked.privateKey;
    identity.historyPublicKey = key.publicKey;
    identity.historyKeySealed = locked.sealed;
    await writeIdentity(await openDatabase(), identity);
    this.identity = Promise.resolve(identity);
  }

  /**
   * The ONE place the history key's raw bytes are opened: decrypts them into memory for `use`, then
   * overwrites the buffer. Throws when this device does not hold the key.
   */
  private async withHistoryKeyBytes<T>(use: (pkcs8: Uint8Array) => Promise<T>): Promise<T> {
    const identity = await this.loadIdentity();
    if (!identity.historyKeySealed || !identity.historyKeyId) {
      throw new Error('This device does not hold your history key.');
    }
    const pkcs8 = await unlockSealedHistoryKey(this.userId, identity.historyKeyId, identity.historyKeySealed);
    try {
      return await use(pkcs8);
    } finally {
      pkcs8.fill(0);
    }
  }

  /**
   * Seals the history key to ANOTHER device, granting it access without a QR transfer.
   *
   * Must only be called after the user has explicitly approved that device: the backend supplies the
   * public key being sealed to, so an unverified call here is exactly the substitution risk noted in
   * docs/account-key-recovery.md §5.1.
   */
  async grantHistoryKeyToDevice(targetDeviceId: string): Promise<void> {
    const identity = await this.loadIdentity();
    if (!identity.historyKeySealed || !identity.historyEpoch) {
      throw new Error('This device does not hold your history key, so it cannot grant access.');
    }
    const epoch = identity.historyEpoch;
    const targetPublicKey = await this.lookupOwnDevicePublicKey(targetDeviceId);
    const wrappedKey = await this.withHistoryKeyBytes((pkcs8) =>
      wrapToDeviceKey(pkcs8, targetPublicKey, {
        userId: this.userId,
        epoch,
        method: 'DEVICE',
        wrapId: targetDeviceId,
      })
    );
    await ChatApi.putHistoryWrap({ epoch, method: 'DEVICE', wrapId: targetDeviceId, wrappedKey });
    this.invalidateHistoryState();
  }

  /**
   * The passkey status records of the active epoch (no key in them), and whether this device holds
   * the active key. Status per passkey is derived from these plus the Cognito list (passkey-status.ts).
   */
  async passkeyRecords(): Promise<{ activeEpoch?: number; records: PasskeyRecord[]; holdsActiveKey: boolean }> {
    const [state, identity] = await Promise.all([this.historyStateFresh(), this.loadIdentity()]);
    const records = (state.wraps ?? [])
      .filter((w) => isPasskeyRecord(w))
      .map((w) => ({ epoch: w.epoch, method: w.method as PasskeyRecordMethod, wrapId: w.wrapId }));
    return {
      activeEpoch: state.activeEpoch,
      records,
      holdsActiveKey: Boolean(
        state.activeEpoch && identity.historyPrivateKey && identity.historyKeySealed && identity.historyEpoch === state.activeEpoch
      ),
    };
  }

  /**
   * Deletes every record for a passkey (`PASSKEY_BLOB`, `PASSKEY_SIGNIN_ONLY`) on every epoch, after
   * the member removed it, or when it is no longer in the account's Cognito list. A 404 counts as done.
   */
  async revokePasskeyRecords(credentialId: string): Promise<void> {
    const state = await ChatApi.getHistoryState();
    const wrapId = normalizeCredentialId(credentialId);
    // The listed records keep the spelling the server has; other epochs use the normalized id.
    const listed = (state.wraps ?? []).filter(
      (w) => isPasskeyRecord(w) && normalizeCredentialId(w.wrapId) === wrapId
    );
    const targets = new Map<string, { epoch: number; method: PasskeyRecordMethod; wrapId: string }>();
    for (const w of listed) targets.set(`${w.epoch}|${w.method}|${w.wrapId}`, { epoch: w.epoch, method: w.method as PasskeyRecordMethod, wrapId: w.wrapId });
    for (const { epoch } of state.epochs ?? []) {
      if (epoch === state.activeEpoch) continue;
      for (const method of ['PASSKEY_BLOB', 'PASSKEY_SIGNIN_ONLY'] as const) {
        targets.set(`${epoch}|${method}|${wrapId}`, { epoch, method, wrapId });
      }
    }
    try {
      for (const t of targets.values()) {
        try {
          await ChatApi.revokeHistoryWrap(t.epoch, t.method, t.wrapId);
        } catch (error) {
          if ((error as { status?: number })?.status !== 404) throw error;
        }
      }
    } finally {
      this.invalidateHistoryState();
    }
  }

  /**
   * "Start over with new encryption keys": establishes epoch N+1 with a fresh history key, deliberately
   * abandoning access to earlier history on this account. The floor of the unlock ladder, and the web
   * counterpart of the iOS and Android `resetHistoryKey`.
   *
   * Records a HORIZON (`horizonAt` = now) rather than deleting anything. The chat store keeps one shared
   * copy of each message, so deleting would destroy the peer's copy too, and it buys no confidentiality
   * since that ciphertext is already unreadable without the old key. See
   * OneHookBackend/docs/account-key-recovery.md §4.
   *
   * Recovery for the new key: a DEVICE wrap for this browser goes in the same call (the backend refuses
   * an epoch nothing can open). Storing the new key in a passkey is a separate prompt the caller offers
   * (StartOverDialog). Web has no platform escrow.
   *
   * Callers MUST confirm with the member first.
   *
   * @returns true when this browser established the new epoch and now holds its key; false when another
   *          device established an epoch first (409), in which case nothing changed here
   */
  async resetHistoryKey(): Promise<boolean> {
    // The backend authorises epoch writes for registered devices only.
    await this.ensureDeviceRegistered();
    const identity = await this.loadIdentity();
    if (!identity.deviceId || !identity.devicePublicKey) {
      throw new Error('This device is not registered for encrypted chat yet.');
    }

    // Read fresh, never from the cache: the epoch number is the compare-and-set token.
    const state = await ChatApi.getHistoryState();
    const currentEpoch = state.activeEpoch ?? 0;
    const nextEpoch = currentEpoch + 1;

    const pair = await generateKeyPair(true);
    const pkcs8 = new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey));
    try {
      const keyId = randomId();

      let established: EstablishEpochResponse;
      try {
        established = await ChatApi.establishHistoryEpoch({
          epoch: nextEpoch,
          expectedEpoch: currentEpoch,
          keyId,
          publicKey: await exportPublicKey(pair.publicKey),
          // Every epoch after the first is a reset, so the backend requires a horizon (and rejects one on
          // the first epoch). This is the line the chat renders as "earlier messages aren't available".
          horizonAt: currentEpoch > 0 ? Date.now() : undefined,
          wraps: [
            {
              method: 'DEVICE',
              wrapId: identity.deviceId,
              wrappedKey: await wrapToDeviceKey(pkcs8, await exportPublicKey(identity.devicePublicKey), {
                userId: this.userId,
                epoch: nextEpoch,
                method: 'DEVICE',
                wrapId: identity.deviceId,
              }),
            },
          ],
        });
      } catch (error) {
        this.invalidateHistoryState();
        // 409: another device established that epoch first. Our key is not the account's key.
        if ((error as { status?: number })?.status === 409) return false;
        throw error;
      }
      this.invalidateHistoryState();
      if (!established.established) return false;

      await this.storeHistoryKey(identity, { keyId, epoch: nextEpoch, pkcs8, publicKey: pair.publicKey });
      // The new epoch was established WITH this device's own DEVICE wrap.
      await this.confirmDeviceWrap(nextEpoch);
      // New messages must wrap to the NEW history public key, which the registry now advertises.
      this.selfRegistry = null;
      return true;
    } finally {
      pkcs8.fill(0);
    }
  }

  /**
   * The active epoch's history horizon, if it has one.
   *
   * Set only on an epoch created by a reset ("Start over with new encryption keys", offered in account
   * settings here and as "Start over on this device" in the iOS and Android apps). Messages older than
   * this cannot be read on this account, so the UI shows one marker instead of a wall of individually
   * locked bubbles.
   */
  async historyHorizon(): Promise<number | undefined> {
    const state = await this.historyStateFresh();
    if (!state.activeEpoch) return undefined;
    return state.epochs.find((e) => e.epoch === state.activeEpoch)?.horizonAt;
  }

  // ── v2 internals ───────────────────────────────────────────────────────────────────────────────

  private async collectV2Targets(peerId: string, matchId: string): Promise<WireTarget[]> {
    const peerRegistry = await this.peerRegistry(peerId, matchId);
    const peerDevices = (peerRegistry.devices ?? []).filter(isUsableV2Device);
    if (!peerDevices.length) return [];

    const selfRegistry = await this.selfRegistryFresh();
    const selfDevices = (selfRegistry.devices ?? []).filter(isUsableV2Device);
    const identity = await this.loadIdentity();

    const targets: WireTarget[] = [];
    if (identity.deviceId && identity.devicePublicKey) {
      targets.push({
        id: deviceTargetId(identity.deviceId),
        publicKey: await exportPublicKey(identity.devicePublicKey),
      });
    }
    for (const device of selfDevices) {
      targets.push({ id: deviceTargetId(device.deviceId), publicKey: device.publicKey });
    }
    for (const device of peerDevices) {
      targets.push({ id: deviceTargetId(device.deviceId), publicKey: device.publicKey });
    }
    // Both members' account-history keys, so either member can recover this message on a new device.
    if (selfRegistry.accountHistoryKey?.publicKey) {
      targets.push({
        id: historyTargetId(this.userId, selfRegistry.accountHistoryKey.keyId),
        publicKey: selfRegistry.accountHistoryKey.publicKey,
      });
    }
    if (peerRegistry.accountHistoryKey?.publicKey) {
      targets.push({
        id: historyTargetId(peerId, peerRegistry.accountHistoryKey.keyId),
        publicKey: peerRegistry.accountHistoryKey.publicKey,
      });
    }
    return targets;
  }

  private async v2Recipients(): Promise<WireRecipient[]> {
    const identity = await this.loadIdentity();
    const recipients: WireRecipient[] = [];
    // Own device key first, account-history key second (device-preferred decryption).
    if (identity.deviceId && identity.devicePrivateKey) {
      recipients.push({
        id: deviceTargetId(identity.deviceId),
        privateKey: identity.devicePrivateKey,
      });
    }
    if (identity.historyKeyId && identity.historyPrivateKey) {
      recipients.push({
        id: historyTargetId(this.userId, identity.historyKeyId),
        privateKey: identity.historyPrivateKey,
      });
    }
    return recipients;
  }

  private peerRegistry(peerId: string, matchId: string): Promise<DeviceRegistry> {
    const cacheKey = `${matchId}:${peerId}`;
    const cached = this.peerRegistries.get(cacheKey);
    if (cached) return cached;
    const pending = ChatApi.getPeerDevices(peerId, matchId).catch((error) => {
      this.peerRegistries.delete(cacheKey);
      throw error;
    });
    this.peerRegistries.set(cacheKey, pending);
    return pending;
  }

  /** Reads history state once per manager, then serves the cached copy. */
  private historyStateFresh(): Promise<HistoryState> {
    if (this.historyState) return this.historyState;
    const pending = ChatApi.getHistoryState().catch((error) => {
      // Do not cache a failure: a transient error must not make the whole session believe the account
      // has no epoch, which would send every unlock straight to the QR fallback.
      this.historyState = null;
      throw error;
    });
    this.historyState = pending;
    return pending;
  }

  /** Drops the cached state after any write that could change it. */
  private invalidateHistoryState(): void {
    this.historyState = null;
  }

  private selfRegistryFresh(): Promise<DeviceRegistry> {
    if (this.selfRegistry) return this.selfRegistry;
    const pending = ChatApi.getSelfDevices().catch((error) => {
      this.selfRegistry = null;
      throw error;
    });
    this.selfRegistry = pending;
    return pending;
  }

  private async registerIdentity(identity: StoredIdentity): Promise<Awaited<ReturnType<typeof ChatApi.registerDevice>>> {
    if (!identity.deviceId || !identity.devicePublicKey) {
      throw new Error('Device identity is missing after migration.');
    }
    return ChatApi.registerDevice({
      deviceId: identity.deviceId,
      publicKey: await exportPublicKey(identity.devicePublicKey),
      platform: PLATFORM,
      displayName: this.defaultDisplayName(),
      maxEnvelopeVersion: MAX_ENVELOPE_VERSION,
    });
  }

  private ensureDeviceRegistered(): Promise<void> {
    if (this.registration) return this.registration;
    this.registration = (async () => {
      const db = await openDatabase();
      let identity = await this.loadIdentity();

      let response: Awaited<ReturnType<typeof ChatApi.registerDevice>>;
      try {
        response = await this.registerIdentity(identity);
      } catch (error) {
        if (errorCode(error) !== 'DEVICE_REVOKED') throw error;
        // This device was removed from the account. Unless the member already signed in again since
        // (`signOut: false`), delete its keys here, so the next sign-in starts fresh with a new device
        // id, and tell the app to sign out.
        if (deviceRevokedSignsOut(error) || !identity.deviceId) {
          await this.handleDeviceRevoked();
          throw new DeviceRevokedError();
        }
        // Signed in again after the removal (it signed out once already): delete this account's keys
        // here and register as a new device, staying signed in. Once only: a second refusal signs out.
        await deleteLocalKeys(this.userId, identity.deviceId);
        this.identity = null;
        this.selfRegistry = null;
        this.invalidateHistoryState();
        identity = await this.loadIdentity();
        try {
          response = await this.registerIdentity(identity);
        } catch (retryError) {
          if (errorCode(retryError) === 'DEVICE_REVOKED') {
            await this.handleDeviceRevoked();
            throw new DeviceRevokedError();
          }
          throw retryError;
        }
      }

      // Registration no longer proposes a history key. It used to, first-write-wins, which left the
      // winner holding the only copy and every later device permanently "future-only" — able to wrap new
      // messages to history but never to read it, and dependent on that one device surviving. Epoch 1 is
      // now established by `ensureHistoryEpoch()` through an endpoint that requires a wrap set in the
      // same call, so a history key can never exist with no way to unlock it.
      //
      // What this device DOES take from the response is the history PUBLIC key, so it can wrap new
      // messages to history immediately. Whether it can READ history is decided by the wraps on the
      // active epoch — see `unlockHistoryKey()`.
      if (response.accountHistoryKey?.publicKey && !identity.historyKeyId) {
        identity.historyKeyId = response.accountHistoryKey.keyId;
        identity.historyPublicKey = await importEcdhPublicKey(response.accountHistoryKey.publicKey);
        await writeIdentity(db, identity);
      }

      // POST /chat/devices intentionally returns only the registered device, not the full list.
      // Read the authoritative registry after persisting any accepted key so subsequent sends fan
      // out to all sender devices and the management UI is complete.
      this.selfRegistry = Promise.resolve(await ChatApi.getSelfDevices());
    })().catch((error) => {
      this.registration = null;
      throw error;
    });
    return this.registration;
  }

  private async handleDeviceRevoked(): Promise<void> {
    this.identity = null;
    await handleThisDeviceRemoved(this.userId);
  }

  private defaultDisplayName(): string {
    if (typeof navigator !== 'undefined' && navigator.userAgent) {
      const ua = navigator.userAgent;
      const platform =
        /iPhone|iPad|iPod/.test(ua)
          ? 'iOS'
          : /Android/.test(ua)
            ? 'Android'
            : /Macintosh/.test(ua)
              ? 'Mac'
              : /Windows/.test(ua)
                ? 'Windows'
                : /Linux/.test(ua)
                  ? 'Linux'
                  : 'Web';
      const browser = /Firefox\//.test(ua)
        ? 'Firefox'
        : /Edg\//.test(ua)
          ? 'Edge'
          : /Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Browser';
      return `${browser} on ${platform}`;
    }
    return 'Web';
  }

  // ── Identity storage ───────────────────────────────────────────────────────────────────────────

  /**
   * Loads this device's identity, creating it on first use.
   *
   * A record written before wire v1 was removed also carries the old v1 identity key pair. It is
   * neither read nor deleted here: `StoredIdentity` no longer declares those fields, so they are
   * simply inert. Rewriting every stored record to strip them would risk the one thing that must not
   * be lost — the device and account-history keys sitting beside them.
   */
  private async loadIdentity(): Promise<StoredIdentity> {
    // Removed from the account on this page: no new keys until the member signs in again.
    if (revokedHandled.has(this.userId)) throw new DeviceRevokedError();
    if (!this.identity) {
      // Every manager for this user shares one load (see `sharedIdentityLoads`), so concurrent
      // components cannot each create a device.
      let shared = sharedIdentityLoads.get(this.userId);
      if (!shared) {
        const userId = this.userId;
        shared = withIdentityLock(userId, async () => {
          const db = await openDatabase();
          // Read INSIDE the lock: another tab may have created the record while this one waited.
          const existing = await readIdentity(db, userId);
          if (existing && existing.deviceId && existing.devicePrivateKey) {
            return existing;
          }

          // Another tab may finish first while Web Crypto is generating our candidate.
          // Re-read inside the write transaction and preserve any legacy history fields.
          const devicePair = await generateKeyPair();
          return updateKeyRecord(db, STORE_NAME, userId, (store, stored) => {
            if (stored?.deviceId && stored.devicePrivateKey) return stored;
            const identity: StoredIdentity = {
              ...stored,
              userId,
              deviceId: stored?.deviceId ?? randomId(),
              devicePrivateKey: devicePair.privateKey,
              devicePublicKey: devicePair.publicKey,
            };
            store.put(identity);
            return identity;
          });
        }).catch((error) => {
          if (sharedIdentityLoads.get(userId) === shared) sharedIdentityLoads.delete(userId);
          throw error;
        });
        sharedIdentityLoads.set(userId, shared);
      }
      this.identity = shared.catch((error) => {
        this.identity = null;
        throw error;
      });
    }
    return this.identity;
  }

  /**
   * Makes sure this browser can re-open history after its local copy is dropped: confirms (and if
   * needed publishes) a DEVICE wrap for this device on the active epoch.
   *
   * @returns `true` when dropping the local history key is safe — there is nothing to drop, or a
   *          DEVICE wrap for this device exists. `false` when that cannot be established.
   */
  async ensureRecoverableOnThisDevice(): Promise<boolean> {
    const identity = await this.loadIdentity();
    if (!identity.historyPrivateKey && !identity.historyKeySealed) return true;
    if (!identity.deviceId || !identity.devicePublicKey) return false;

    const state = await this.historyStateFresh();
    const activeEpoch = state.activeEpoch;
    if (!activeEpoch) return false;

    if (this.hasOwnDeviceWrap(state, identity.deviceId)) {
      await this.confirmDeviceWrap(activeEpoch);
      return true;
    }

    // Only a key this device holds for the ACTIVE epoch, with its raw bytes, can be re-wrapped.
    if (!identity.historyKeySealed || identity.historyEpoch !== activeEpoch) return false;

    const deviceId = identity.deviceId;
    const devicePublicKey = await exportPublicKey(identity.devicePublicKey);
    const wrappedKey = await this.withHistoryKeyBytes((pkcs8) =>
      wrapToDeviceKey(pkcs8, devicePublicKey, { userId: this.userId, epoch: activeEpoch, method: 'DEVICE', wrapId: deviceId })
    );
    await ChatApi.putHistoryWrap({ epoch: activeEpoch, method: 'DEVICE', wrapId: deviceId, wrappedKey });
    this.invalidateHistoryState();
    await this.confirmDeviceWrap(activeEpoch);
    return true;
  }

  /** Whether the server's active-epoch wraps include this device's own DEVICE wrap. */
  private hasOwnDeviceWrap(state: HistoryState, deviceId: string | undefined): boolean {
    if (!deviceId || !state.activeEpoch) return false;
    return (state.wraps ?? []).some(
      (w) => w.method === 'DEVICE' && w.wrapId === deviceId && Boolean(w.wrappedKey) && w.epoch === state.activeEpoch
    );
  }

  /**
   * Records `deviceWrapConfirmedEpoch` (see {@link StoredIdentity}) on the stored identity and the cached
   * one, so a later write of the cached identity keeps it. Best effort: it only helps a later sign-out.
   */
  private async confirmDeviceWrap(epoch: number | undefined): Promise<void> {
    if (!epoch) return;
    try {
      const cached = this.identity ? await this.identity.catch(() => null) : null;
      if (cached) cached.deviceWrapConfirmedEpoch = epoch;
      const db = await openDatabase();
      const stored = await readIdentity(db, this.userId);
      if (!stored || stored.deviceWrapConfirmedEpoch === epoch) return;
      stored.deviceWrapConfirmedEpoch = epoch;
      await writeIdentity(db, stored);
    } catch {
      /* never fails the caller */
    }
  }

  /**
   * Removes the account-history PRIVATE key from this browser's store, keeping the device identity and
   * the history PUBLIC key (still needed to wrap new messages to history). Call only after
   * {@link ensureRecoverableOnThisDevice} returned `true`.
   */
  async dropLocalHistoryKey(): Promise<void> {
    const db = await openDatabase();
    const stored = await readIdentity(db, this.userId);
    if (!stored) return;
    delete stored.historyPrivateKey;
    delete stored.historyKeySealed;
    await writeIdentity(db, stored);
    this.identity = null;
    sharedIdentityLoads.delete(this.userId);
  }
}
