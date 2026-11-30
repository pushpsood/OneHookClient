/**
 * Message certificates (OneHookBackend/docs/message-franking.md §6): `CertifyMessages` on the Chat
 * service, through the generated SDK (`ChatApi.certifyMessages`).
 *
 * The app reveals verifiable messages (their exact plaintext bytes and franking keys, kept since they
 * were opened: chat-inbound.ts) and the Chat service checks each against the commitment stored at send
 * time, renders `T(m)` and signs a compact JWS naming the real sender. Mr OneHook (`purpose:
 * "mr_onehook"`) and the moderation portal (`purpose: "report"`) accept match messages only as these
 * certificates.
 *
 *  - Proofs are `{ messageId, timestamp, plaintext: base64, frankingKey: base64url }`, at most 50 per
 *    request, so a longer list is certified in chunks of 50 (one certificate each, in order).
 *  - `400 PROOF_INVALID` with `index`: that message is dropped ("This message can't be verified") and
 *    the chunk is retried once.
 *  - `403 RESTRICTED_BY_PARTNER` (Mr OneHook only): the partner doesn't allow their messages to be shared
 *    with Mr OneHook. `403 NOT_A_PARTICIPANT`: not this member's match (or, for Mr OneHook, no longer
 *    active). Both stop.
 *
 * Plaintexts, franking keys and certificates are never logged.
 */
import {
  CertificatePurpose,
  type CertifiedMessage,
  type CertifyMessagesRequest,
  type CertifyMessagesResponse,
  type MessageProof,
} from 'onehook-api-client';
import { ChatApi } from '../api/chat';
import { errorCode, errorStatus } from './api-errors';
import { toBase64Url, toStandardBase64, type FrankingMaterial } from './message-franking';

export { CertificatePurpose };
export type { CertifiedMessage };

/** At most this many proofs in one `CertifyMessages` request. */
export const CERTIFY_CHUNK_SIZE = 50;

/** Shown for a message that has no valid commitment, or that Chat could not verify. */
export const CANT_BE_VERIFIED_COPY = 'This message can’t be verified.';

/** A message this device can reveal: its sort key and the franking material kept with it. */
export interface CertifiableMessage {
  messageId: string;
  /** The message's timestamp (its sort key), epoch ms, as `getMessages` returned it. */
  timestamp: number;
  franking: FrankingMaterial;
}

/** One `CertifyMessages` result (a certificate and its items, in the order of the proofs). */
export type MessageCertificate = Omit<CertifyMessagesResponse, '$metadata'>;

export interface CertifyResult {
  /** One per chunk, in order (oldest chunk first when the input was oldest first). */
  certificates: MessageCertificate[];
  /** Every certified item, in order. */
  items: CertifiedMessage[];
  /** Messages Chat refused (`PROOF_INVALID`) and that were dropped. */
  dropped: string[];
}

export type CertifyErrorCode =
  | 'RESTRICTED_BY_PARTNER'
  | 'NOT_A_PARTICIPANT'
  | 'PROOF_INVALID'
  | 'UNAVAILABLE'
  | 'FAILED';

/** A certification that cannot go on. `dropped` lists messages already dropped as unverifiable. */
export class CertifyError extends Error {
  constructor(
    public readonly code: CertifyErrorCode,
    public readonly status: number | undefined,
    public readonly dropped: string[] = []
  ) {
    super(`Messages could not be certified (${code}).`);
    this.name = 'CertifyError';
  }
}

export function isCertifyError(err: unknown, code?: CertifyErrorCode): err is CertifyError {
  return err instanceof CertifyError && (code === undefined || err.code === code);
}

/** The chat message parts {@link certifiableMessage} reads. */
export interface FrankedMessageView {
  messageId: string;
  timestamp: number;
  status?: string | null;
  undecryptable?: boolean;
  verifiable?: boolean;
  franking?: FrankingMaterial;
}

const UNSETTLED = new Set(['SENDING', 'FAILED']);

/** The message as something Chat can certify, or null: not verifiable, unsettled or undecryptable. */
export function certifiableMessage(view: FrankedMessageView): CertifiableMessage | null {
  if (!view.verifiable || !view.franking || view.undecryptable) return null;
  if (view.status && UNSETTLED.has(String(view.status).toUpperCase())) return null;
  const timestamp = Number(view.timestamp);
  if (!view.messageId || !Number.isFinite(timestamp)) return null;
  return { messageId: view.messageId, timestamp, franking: view.franking };
}

/** The proof Chat checks: the exact bytes as standard base64, the franking key as unpadded base64url. */
export function messageProof(message: CertifiableMessage): MessageProof {
  return {
    messageId: message.messageId,
    timestamp: message.timestamp,
    plaintext: toStandardBase64(message.franking.plaintext),
    frankingKey: toBase64Url(message.franking.frankingKey),
  };
}

export interface CertifyDeps {
  /** Defaults to `ChatApi.certifyMessages` (the generated SDK). */
  certify?: (request: CertifyMessagesRequest) => Promise<CertifyMessagesResponse>;
}

/** `index` of a `PROOF_INVALID` (on the SDK exception, kept by `callSdk` as `details`). */
function proofIndex(err: unknown): number | undefined {
  const candidates = [err, (err as { details?: unknown } | null)?.details];
  for (const c of candidates) {
    const index = (c as { index?: unknown } | null | undefined)?.index;
    if (typeof index === 'number' && Number.isInteger(index)) return index;
  }
  return undefined;
}

function classify(err: unknown, dropped: string[]): CertifyError {
  const code = errorCode(err);
  const status = errorStatus(err);
  if (code === 'RESTRICTED_BY_PARTNER') return new CertifyError('RESTRICTED_BY_PARTNER', status, dropped);
  if (code === 'NOT_A_PARTICIPANT') return new CertifyError('NOT_A_PARTICIPANT', status, dropped);
  if (code === 'PROOF_INVALID') return new CertifyError('PROOF_INVALID', status, dropped);
  if (status === 503 || status === 0 || status === undefined) return new CertifyError('UNAVAILABLE', status, dropped);
  return new CertifyError('FAILED', status, dropped);
}

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Certifies messages for `purpose`, in chunks of {@link CERTIFY_CHUNK_SIZE} (the order is kept). A
 * `PROOF_INVALID` drops that message and retries the chunk once; a chunk left empty is skipped.
 *
 * @throws {CertifyError} RESTRICTED_BY_PARTNER, NOT_A_PARTICIPANT, PROOF_INVALID (a second one in a
 *         chunk), UNAVAILABLE (503 or no response) or FAILED (anything else).
 */
export async function certifyMessages(
  matchId: string,
  purpose: CertificatePurpose,
  messages: readonly CertifiableMessage[],
  deps: CertifyDeps = {}
): Promise<CertifyResult> {
  const certify = deps.certify ?? ChatApi.certifyMessages;
  const result: CertifyResult = { certificates: [], items: [], dropped: [] };
  for (const part of chunk(messages, CERTIFY_CHUNK_SIZE)) {
    let pending = [...part];
    let retried = false;
    while (pending.length > 0) {
      try {
        const out = await certify({ matchId, purpose, proofs: pending.map(messageProof) });
        result.certificates.push({ certificate: out.certificate, expiresAt: out.expiresAt, items: out.items });
        result.items.push(...out.items);
        break;
      } catch (err) {
        const index = proofIndex(err);
        if (
          errorCode(err) === 'PROOF_INVALID' &&
          !retried &&
          index !== undefined &&
          index >= 0 &&
          index < pending.length
        ) {
          retried = true;
          result.dropped.push(pending[index].messageId);
          pending = pending.filter((_, i) => i !== index);
          continue;
        }
        throw classify(err, result.dropped);
      }
    }
  }
  return result;
}
