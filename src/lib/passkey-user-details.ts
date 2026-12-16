/**
 * What a member's password manager shows for their OneHook passkeys, and keeping it right.
 *
 * Cognito's passkey creation options name the user by the account's Cognito username, an opaque
 * 64-hex string that means nothing to the member. So:
 *
 * - On creation, {@link withPasskeyUserLabel} replaces `publicKey.user.name` and `.displayName` with a
 *   label the member recognises ("jamir · +91 ••••• •8886", see {@link passkeyLabel}). `user.id` (the
 *   WebAuthn user handle, which sign-in maps back to the account) is left as Cognito issued it. The
 *   relying party never verifies `name` / `displayName`; they are only shown by the authenticator.
 * - After every sign-in and after adding a passkey, {@link signalPasskeyUserDetails} renames passkeys
 *   created earlier (WebAuthn Signal API `signalCurrentUserDetails`).
 * - After the account is deleted, {@link signalAccountPasskeysRemoved} tells the password manager that
 *   none of the account's passkeys are accepted any more (`signalAllAcceptedCredentials` with an
 *   empty list), so it hides or removes them.
 * - When a chosen passkey's account no longer exists (sign-in screen), {@link
 *   signalUnknownPasskeyCredential} tells the password manager that credential is unknown
 *   (`signalUnknownCredential`).
 *
 * The signals are fire and forget: feature detected, never thrown, never awaited by the flow that
 * triggers them, and skipped on localhost (the passkeys belong to onehook.club, see local-dev.ts).
 */
import type { SignedInAccount } from './cognito-auth';
import { isLocalDevHost } from './local-dev';
import { PASSKEY_RP_ID } from './passkey-account-picker';
import { maskPhone, normalizeUserHandle, userHandleToBase64Url } from './remembered-accounts';

export const PASSKEY_LABEL_SEPARATOR = ' · ';

/**
 * "jamir · +91 ••••• •8886": the member's username and masked phone, either alone when the other is
 * missing, or null when there is neither (Cognito's own values are then kept).
 */
export function passkeyLabel(parts: { username?: string | null; maskedPhone?: string | null }): string | null {
  const label = [parts.username, parts.maskedPhone]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(PASSKEY_LABEL_SEPARATOR);
  return label || null;
}

/** The label for the signed-in account: its `preferred_username` and its masked phone number. */
export function passkeyLabelForAccount(account: SignedInAccount | null | undefined): string | null {
  if (!account) return null;
  return passkeyLabel({ username: account.preferredUsername, maskedPhone: maskPhone(account.phoneNumber) });
}

/**
 * The creation options with `publicKey.user.name` and `.displayName` set to `label`; everything else
 * (including `user.id`) is the same value. Options without `publicKey.user` are returned unchanged.
 */
export function withUserLabel(
  options: CredentialCreationOptions | undefined,
  label: string
): CredentialCreationOptions | undefined {
  const publicKey = options?.publicKey;
  if (!publicKey?.user) return options;
  return { ...options, publicKey: { ...publicKey, user: { ...publicKey.user, name: label, displayName: label } } };
}

function userIdToBase64Url(id: BufferSource | undefined): string | null {
  try {
    if (!id) return null;
    if (id instanceof ArrayBuffer || id instanceof Uint8Array) return userHandleToBase64Url(id);
    if (ArrayBuffer.isView(id)) return userHandleToBase64Url(new Uint8Array(id.buffer, id.byteOffset, id.byteLength));
    return null;
  } catch {
    return null;
  }
}

/**
 * Runs `fn` with every `navigator.credentials.create` it makes carrying `label` as the user's name
 * and display name (see {@link withUserLabel}), then restores the original `create`, whether `fn`
 * succeeds or throws. Same technique as passkey-immediate.ts: Amplify's `associateWebAuthnCredential`
 * looks `navigator.credentials.create` up at call time and has no option for the user's name.
 *
 * `onUserHandle` receives the request's `user.id` as base64url (the account's WebAuthn user handle).
 * With no label, `fn` runs untouched.
 */
export async function withPasskeyUserLabel<T>(
  label: string | null,
  fn: () => Promise<T>,
  options: { credentials?: CredentialsContainer; onUserHandle?: (userHandle: string) => void } = {}
): Promise<T> {
  const credentials =
    options.credentials ?? (typeof navigator !== 'undefined' ? navigator.credentials : undefined);
  if (!label || !credentials || typeof credentials.create !== 'function') return fn();
  const hadOwnCreate = Object.prototype.hasOwnProperty.call(credentials, 'create');
  const original = credentials.create;
  credentials.create = (request?: CredentialCreationOptions) => {
    const handle = userIdToBase64Url(request?.publicKey?.user?.id);
    if (handle) {
      try {
        options.onUserHandle?.(handle);
      } catch {
        /* the label is a convenience; never break registration */
      }
    }
    return original.call(credentials, withUserLabel(request, label));
  };
  try {
    return await fn();
  } finally {
    if (hadOwnCreate) credentials.create = original;
    else delete (credentials as { create?: unknown }).create;
  }
}

// ── WebAuthn Signal API ────────────────────────────────────────────────────────────────────────────

interface SignalApi {
  signalCurrentUserDetails?: (options: {
    rpId: string;
    userId: string;
    name: string;
    displayName: string;
  }) => Promise<void>;
  signalAllAcceptedCredentials?: (options: {
    rpId: string;
    userId: string;
    allAcceptedCredentialIds: string[];
  }) => Promise<void>;
  signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
}

export interface SignalDeps {
  /** Defaults to the global `PublicKeyCredential`. */
  api?: SignalApi | null;
  /** Defaults to the page's hostname. */
  hostname?: string;
}

function signalApi(deps: SignalDeps): SignalApi | null {
  if (isLocalDevHost(deps.hostname)) return null;
  if (deps.api !== undefined) return deps.api;
  const pkc = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
  return pkc && (typeof pkc === 'function' || typeof pkc === 'object') ? (pkc as SignalApi) : null;
}

/** Runs one signal call; resolves when it settles and never rejects or throws. */
async function settle(call: () => Promise<void> | undefined): Promise<void> {
  try {
    await call();
  } catch {
    /* unsupported provider, invalid handle, ...: the signal is a hint only */
  }
}

/**
 * Asks the password manager to show `label` as the name of this account's passkeys
 * (`PublicKeyCredential.signalCurrentUserDetails`). Does nothing without a handle or label, on
 * localhost or in a browser without the method. Never rejects; callers don't wait for it.
 */
export function signalPasskeyUserDetails(
  userHandle: string | null | undefined,
  label: string | null | undefined,
  deps: SignalDeps = {}
): Promise<void> {
  const handle = userHandle ? normalizeUserHandle(userHandle) : '';
  if (!handle || !label) return Promise.resolve();
  // Browsers show a "passkey updated" notice for every signal, so a name is sent once: the label last
  // sent for each user handle is kept in this browser, and nothing is sent while it's unchanged.
  if (reportedPasskeyLabels()[handle] === label) return Promise.resolve();
  return settle(async () => {
    const api = signalApi(deps);
    if (typeof api?.signalCurrentUserDetails !== 'function') return undefined;
    await api.signalCurrentUserDetails({ rpId: PASSKEY_RP_ID, userId: handle, name: label, displayName: label });
    noteReportedPasskeyLabel(handle, label);
  });
}

const REPORTED_LABELS_KEY = 'oh.passkeyNamesReported.v1';

function reportedPasskeyLabels(): Record<string, string> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(REPORTED_LABELS_KEY) ?? '{}') as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Forgets the name reported for an account's passkeys (the account was deleted). Never throws. */
export function forgetReportedPasskeyLabel(userHandle: string | null | undefined): void {
  const handle = userHandle ? normalizeUserHandle(userHandle) : '';
  if (!handle) return;
  try {
    const labels = reportedPasskeyLabels();
    if (!(handle in labels)) return;
    delete labels[handle];
    window.localStorage.setItem(REPORTED_LABELS_KEY, JSON.stringify(labels));
  } catch {
    /* storage unavailable */
  }
}

function noteReportedPasskeyLabel(handle: string, label: string): void {
  try {
    window.localStorage.setItem(REPORTED_LABELS_KEY, JSON.stringify({ ...reportedPasskeyLabels(), [handle]: label }));
  } catch {
    /* storage unavailable: at worst the name is signalled again next time */
  }
}

/**
 * Tells the password manager that no passkey of this account is accepted any more
 * (`PublicKeyCredential.signalAllAcceptedCredentials` with an empty list), after the account is
 * deleted. Same guards as {@link signalPasskeyUserDetails}. Never rejects.
 */
export function signalAccountPasskeysRemoved(
  userHandle: string | null | undefined,
  deps: SignalDeps = {}
): Promise<void> {
  const handle = userHandle ? normalizeUserHandle(userHandle) : '';
  if (!handle) return Promise.resolve();
  return settle(() => {
    const api = signalApi(deps);
    if (typeof api?.signalAllAcceptedCredentials !== 'function') return undefined;
    return api.signalAllAcceptedCredentials({ rpId: PASSKEY_RP_ID, userId: handle, allAcceptedCredentialIds: [] });
  });
}

/**
 * Tells the password manager that this passkey is not accepted (`PublicKeyCredential
 * .signalUnknownCredential`), when the account it belongs to no longer exists. `credentialId` is
 * base64url. Same guards as {@link signalPasskeyUserDetails}. Never rejects; callers don't wait for it.
 */
export function signalUnknownPasskeyCredential(
  credentialId: string | null | undefined,
  deps: SignalDeps = {}
): Promise<void> {
  const id = credentialId ? normalizeUserHandle(credentialId) : '';
  if (!id) return Promise.resolve();
  return settle(() => {
    const api = signalApi(deps);
    if (typeof api?.signalUnknownCredential !== 'function') return undefined;
    return api.signalUnknownCredential({ rpId: PASSKEY_RP_ID, credentialId: id });
  });
}
