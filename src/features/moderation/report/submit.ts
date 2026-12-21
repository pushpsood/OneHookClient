/**
 * Report submit orchestration (OneHook moderation Phase 2, with message franking:
 * OneHookBackend/docs/message-franking.md §8).
 *
 * Order (the reason for it is that `alsoBlock` releases the match, and Chat deletes the conversation's
 * messages when it processes the release, after which nothing can be certified):
 *
 *  1. For eligible chat reports, require consent and certify the evidence window with the Chat service
 *     (`CertifyMessages`, `purpose: "report"`, chunks of 50) — BEFORE the report is filed.
 *  2. File the report (`ReportMember`, `POST /state/reports`), which may also block.
 *  3. Only if the server allows evidence: build the canonical bundle version 2 from the certificates,
 *     presign (`messageCount` = the certified items), PUT the exact bytes, complete with exactly the
 *     certified `messageIds` and their earliest / latest `sentAt`. A `400 EVIDENCE_CERTIFICATE_INVALID`
 *     certifies again once and re-uploads.
 *
 * An unavailable or unverified copy stops a chat report before filing. Upload failures after
 * filing are handled separately so the user can retry without filing a second report.
 *
 * Fully dependency-injected (report API, certification, evidence transport, telemetry, clock) so it is
 * unit-testable without a browser or the network.
 */
import type { CreateReportRequest, CreateReportResponse, ReportCategoryCode } from '../../../api/rest';
import { getCategoryMeta } from './categories';
import { StateApi } from '../../../api/state';
import {
  buildBundle,
  canonicalByteLength,
  canonicalBytes,
  bundleSha256Hex,
  hexToBase64,
  EVIDENCE_WINDOW,
} from './evidence-bundle';
import { selectEvidenceWindow, type EvidenceWindowItem, type SourceMessage } from './window-selection';
import {
  presignEvidence,
  putEvidenceBytes,
  completeEvidence,
  classifyEvidenceError,
  EvidenceError,
  EVIDENCE_CERTIFICATE_INVALID_CODE,
  type EvidenceTransport,
  type RetryOptions,
} from './evidence-api';
import { getMemberIdToken } from './member-auth';
import { trackReport, ReportEvent, type ReportCategory, type ReportSource } from './telemetry';
import {
  CertificatePurpose,
  certifyMessages,
  isCertifyError,
  type CertifiedMessage,
  type CertifyDeps,
} from '../../../lib/message-certify';

/**
 * Outcome of attaching the chat copy:
 *   - `skipped`     : this report does not use chat evidence.
 *   - `not_allowed` : the server said evidence is not accepted for this report (evidenceAllowed:false).
 *   - `empty`       : opted in, but there was nothing in the window to share.
 *   - `attached`    : evidence recorded (including a 409 EVIDENCE_ALREADY_COMPLETED / idempotent complete).
 *   - `terminal`    : the server will never accept evidence here (disabled / not-offered / too-old /
 *                     not-reporter) — a calm, final state with NO Retry.
 *   - `failed`      : a transient failure — the report is filed, Retry is offered.
 */
export type EvidenceOutcome = 'skipped' | 'not_allowed' | 'empty' | 'attached' | 'failed' | 'terminal';

export interface ReportSubmission {
  reportedUserId: string;
  category: ReportCategory;
  details?: string;
  alsoBlock: boolean;
  /** Present only when the flow started from a chat (used as the bundle conversationId too). */
  conversationId?: string;
  source: ReportSource;
  /** The evidence checkbox value. Never pre-ticked; only possible from a chat on an eligible category. */
  shareEvidence: boolean;
  /** Decrypted source messages for the evidence window (only used when shareEvidence). */
  messages?: SourceMessage[];
  includesMedia?: boolean;
}

export interface SubmitDeps {
  createReport?: (body: CreateReportRequest) => Promise<CreateReportResponse>;
  /** `CertifyMessages` (defaults to the generated SDK through `ChatApi.certifyMessages`). */
  certify?: CertifyDeps['certify'];
  evidence?: EvidenceTransport;
  evidenceRetry?: RetryOptions;
  telemetry?: typeof trackReport;
  nowMs?: () => number;
}

export interface SubmitResult {
  reportId: string;
  severity: string;
  evidenceAllowed: boolean;
  blocked: boolean;
  evidenceOutcome: EvidenceOutcome;
}

function defaultEvidenceTransport(): EvidenceTransport {
  return { getToken: getMemberIdToken };
}

/** Build the exact report body. Only `evidenceOffered` ever varies with the checkbox. */
export function buildReportBody(sub: ReportSubmission): CreateReportRequest {
  const details = sub.details?.trim();
  const body: CreateReportRequest = {
    reportedUserId: sub.reportedUserId,
    category: sub.category as ReportCategoryCode,
    alsoBlock: sub.alsoBlock,
    evidenceOffered: sub.shareEvidence,
  };
  if (details) body.details = details;
  if (sub.conversationId) body.conversationId = sub.conversationId;
  return body;
}

/** The Chat service's certificates of the evidence window (purpose `report`), in certification order. */
export interface CertifiedEvidence {
  certificates: string[];
  /** Every certified item, in order: the bundle's messages. */
  items: CertifiedMessage[];
  /** Messages Chat could not verify (dropped). */
  dropped: string[];
}

/**
 * Certifies the evidence window for a report (`purpose: "report"`, chunks of 50, oldest first).
 * @throws {CertifyError}
 */
export async function certifyEvidence(
  conversationId: string,
  window: readonly EvidenceWindowItem[],
  deps: Pick<SubmitDeps, 'certify'> = {}
): Promise<CertifiedEvidence> {
  const result = await certifyMessages(
    conversationId,
    CertificatePurpose.REPORT,
    window.map((w) => w.certifiable),
    deps.certify ? { certify: deps.certify } : {}
  );
  return {
    certificates: result.certificates.map((c) => c.certificate),
    items: result.items,
    dropped: result.dropped,
  };
}

/** Presign, PUT and complete one certified bundle. */
async function uploadCertifiedBundle(
  reportId: string,
  conversationId: string,
  certified: CertifiedEvidence,
  transport: EvidenceTransport,
  retry: RetryOptions | undefined
): Promise<void> {
  const bundle = buildBundle({
    reportId,
    conversationId,
    window: EVIDENCE_WINDOW,
    certificates: certified.certificates,
  });
  const sha256 = await bundleSha256Hex(bundle);
  const sizeBytes = canonicalByteLength(bundle);
  const bytes = canonicalBytes(bundle);

  const presign = await presignEvidence(transport, {
    reportId,
    sizeBytes,
    sha256,
    // The certified messages: the items of all the bundle's certificates together.
    messageCount: certified.items.length,
    includesMedia: false, // no media in this release (docs/MODERATION.md §9.3)
  });

  // The presigned PUT requires the exact checksum header; if the server didn't echo it, compute it
  // from our hash so S3's enforcement still matches our bytes.
  const headers = { ...presign.upload.headers };
  if (!headers['x-amz-checksum-sha256']) headers['x-amz-checksum-sha256'] = hexToBase64(sha256);

  await putEvidenceBytes(transport.fetchImpl, { ...presign.upload, headers }, bytes);

  // Exactly the certified items: the portal requires messageIds = the items' ids and first / last =
  // their earliest / latest sentAt.
  const sentAts = certified.items.map((i) => i.sentAt);
  await completeEvidence(
    transport,
    {
      reportId,
      evidenceId: presign.evidenceId,
      messageIds: certified.items.map((i) => i.messageId),
      firstSentAt: Math.min(...sentAts),
      lastSentAt: Math.max(...sentAts),
    },
    retry
  );
}

/**
 * Upload the certified chat evidence for an already-filed report: certifies the window (unless
 * `certified` was done before the report was filed), builds the canonical v2 bundle, hashes it,
 * presigns, PUTs the exact bytes, and completes (with 503 retry). A `400 EVIDENCE_CERTIFICATE_INVALID`
 * (e.g. the certificates expired before a Retry) certifies again once and uploads a new bundle.
 *
 * Returns the outcome:
 *   - `'attached'` : recorded (also when presign returns 409 EVIDENCE_ALREADY_COMPLETED, or complete
 *                    is idempotent — the evidence already exists server-side).
 *   - `'empty'`    : nothing in the window could be certified (no verifiable message).
 *   - `'terminal'` : the server will never accept evidence here (including Chat's NOT_A_PARTICIPANT) —
 *                    the caller hides Retry.
 *
 * Throws only on a transient/retryable failure (network, 5xx, S3 PUT rejection, exhausted finalize
 * retry, a refused certification); the caller must NOT let that fail the already-filed report, and may
 * offer Retry.
 */
export async function uploadEvidence(
  reportId: string,
  conversationId: string,
  messages: SourceMessage[],
  deps: SubmitDeps = {},
  certified?: CertifiedEvidence
): Promise<Extract<EvidenceOutcome, 'attached' | 'empty' | 'terminal'>> {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const transport = deps.evidence ?? defaultEvidenceTransport();

  const window = selectEvidenceWindow(messages, {
    maxMessages: EVIDENCE_WINDOW.maxMessages,
    maxDays: EVIDENCE_WINDOW.maxDays,
    nowMs: nowMs(),
  });
  if (!certified && window.length === 0) return 'empty';

  try {
    let current = certified ?? (await certifyEvidence(conversationId, window, deps));
    for (let attempt = 0; ; attempt += 1) {
      if (current.items.length === 0) return 'empty';
      try {
        await uploadCertifiedBundle(reportId, conversationId, current, transport, deps.evidenceRetry);
        return 'attached';
      } catch (err) {
        const refused = err instanceof EvidenceError && err.code === EVIDENCE_CERTIFICATE_INVALID_CODE;
        if (!refused || attempt > 0 || window.length === 0) throw err;
        current = await certifyEvidence(conversationId, window, deps);
      }
    }
  } catch (err) {
    // Not this member's conversation: retrying cannot help.
    if (isCertifyError(err, 'NOT_A_PARTICIPANT')) return 'terminal';
    // 409 EVIDENCE_ALREADY_COMPLETED => attached; terminal codes => terminal (no Retry). Anything
    // else is transient and rethrows so the caller can offer Retry.
    const classified = classifyEvidenceError(err);
    if (classified) return classified;
    throw err;
  }
}

/** `POST /state/reports` (State owns reports since chat-only profiles; Matching no longer does). */
async function fileReportWithState(body: CreateReportRequest): Promise<CreateReportResponse> {
  const res = await StateApi.reportMember(body);
  return {
    reportId: String(res.reportId),
    severity: String(res.severity),
    evidenceAllowed: Boolean(res.evidenceAllowed),
  };
}

/** Validation errors that leave the report draft intact and never file or block. */
export class ChatCopyError extends Error {
  constructor(readonly reason: 'consent_required' | 'copy_unavailable') {
    super(reason);
  }
}

export async function submitReport(sub: ReportSubmission, deps: SubmitDeps = {}): Promise<SubmitResult> {
  const createReport = deps.createReport ?? fileReportWithState;
  const emit = deps.telemetry ?? trackReport;

  const evidenceOffered = sub.source === 'chat' && getCategoryMeta(sub.category).evidenceEligible;
  // Also-block releases the match. Obtain a verified copy while the messages still exist.
  let certified: CertifiedEvidence | undefined;
  if (evidenceOffered) {
    if (!sub.conversationId?.trim()) throw new ChatCopyError('copy_unavailable');
    if (!sub.shareEvidence) throw new ChatCopyError('consent_required');
    const window = selectEvidenceWindow(sub.messages ?? [], { nowMs: deps.nowMs ? deps.nowMs() : Date.now() });
    if (!window.length) throw new ChatCopyError('copy_unavailable');
    try {
      certified = await certifyEvidence(sub.conversationId, window, deps);
    } catch {
      throw new ChatCopyError('copy_unavailable');
    }
    if (!certified.certificates.length || !certified.items.length) throw new ChatCopyError('copy_unavailable');
  }

  // Then file the report. Telemetry for the submit outcome is emitted only once the result is
  // known: submit_with/without_evidence after the report is created (201), submit_failed otherwise.
  let response: CreateReportResponse;
  try {
    response = await createReport(buildReportBody({ ...sub, shareEvidence: evidenceOffered }));
  } catch (err) {
    emit(ReportEvent.REPORT_SUBMIT_FAILED, { category: sub.category, source: sub.source });
    throw err;
  }

  emit(evidenceOffered ? ReportEvent.REPORT_SUBMIT_WITH_EVIDENCE : ReportEvent.REPORT_SUBMIT_WITHOUT_EVIDENCE, {
    category: sub.category,
    source: sub.source,
    evidence: evidenceOffered,
  });

  const result: SubmitResult = {
    reportId: response.reportId,
    severity: response.severity,
    evidenceAllowed: response.evidenceAllowed,
    blocked: sub.alsoBlock,
    evidenceOutcome: 'skipped',
  };

  if (!evidenceOffered) return result;
  if (!response.evidenceAllowed) {
    result.evidenceOutcome = 'not_allowed';
    return result;
  }

  try {
    result.evidenceOutcome = await uploadEvidence(
      response.reportId,
      sub.conversationId ?? '',
      sub.messages ?? [],
      deps,
      certified
    );
    // Only a genuine attach is a telemetry success; 'empty'/'terminal' uploaded nothing and are
    // not failures either, so they emit no upload event.
    if (result.evidenceOutcome === 'attached') {
      emit(ReportEvent.REPORT_EVIDENCE_UPLOAD_SUCCEEDED, { category: sub.category, source: sub.source });
    }
  } catch {
    // Evidence failure must NOT fail the report — it is already filed.
    result.evidenceOutcome = 'failed';
    emit(ReportEvent.REPORT_EVIDENCE_UPLOAD_FAILED, { category: sub.category, source: sub.source });
  }
  return result;
}
