/**
 * Report submit orchestration + evidence transport (OneHook moderation Phase 2 with message franking).
 *
 * Covers: submit with and without evidence send IDENTICAL report fields except `evidenceOffered`;
 * the evidence is CERTIFIED (CertifyMessages, purpose report, chunks of 50) BEFORE ReportMember
 * (alsoBlock releases the match and Chat deletes its messages); the bundle is version 2 with the
 * certificates, reproducing the portal golden fixture byte for byte through the real SDK calls;
 * presign messageCount = items, complete = exactly the certified ids / first / last sentAt;
 * EVIDENCE_CERTIFICATE_INVALID certifies again once; EVIDENCE_CERTIFICATE_KEYS_UNAVAILABLE is retried;
 * evidence failure leaves the report filed; the 503 EVIDENCE_FINALIZE_RETRY backoff; MINOR_SAFETY
 * (evidenceAllowed:false) never uploads; and telemetry carries no text / user ids.
 */
import { createModerationEvidenceClient } from '../api/external-sdk-clients';
import { fetchHandler } from './support/sdk-fetch-handler';
import { describe, it, expect, vi } from 'vitest';
import {
  submitReport,
  buildReportBody,
  type ReportSubmission,
  type SubmitDeps,
} from '../features/moderation/report/submit';
import {
  completeEvidence,
  EvidenceError,
  type EvidenceTransport,
} from '../features/moderation/report/evidence-api';
import { ReportCategory } from '../features/moderation/report/categories';
import type { CreateReportRequest, CreateReportResponse } from '../api/rest';
import type { SourceMessage } from '../features/moderation/report/window-selection';
import { fakeCertify, fakeFranking, type CertifyCall } from './support/franking';
import { loadEvidenceFixture } from './support/evidence-fixtures';
import { CertifyMessagesBadRequestError, ForbiddenError } from 'onehook-api-client';

const NOW = Date.parse('2026-10-26T12:00:00.000Z');

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const PRESIGN_BODY = {
  evidenceId: 'ev_test',
  upload: {
    url: 'https://evidence-bucket.s3.ap-south-1.amazonaws.com/pending/rep/ev_test.json?X-Amz-Signature=abc',
    method: 'PUT',
    headers: {
      'x-amz-checksum-sha256': 'PLACEHOLDER',
      'x-amz-server-side-encryption': 'aws:kms',
      'x-amz-server-side-encryption-aws-kms-key-id': 'arn:aws:kms:ap-south-1:1:key/evidence',
      'x-amz-tagging': 'state=pending',
    },
  },
  expiresAt: NOW + 900_000,
};

interface FetchLog {
  presign: number;
  put: number;
  complete: number;
  putHeaders: Record<string, string>[];
  /** Request bodies in order: presign / complete JSON, PUT bytes. */
  bodies: Array<{ kind: 'presign' | 'put' | 'complete'; body: unknown }>;
  /** Shared ordering log (certify, report, presign, put, complete). */
  order?: string[];
}

function bodyText(body: unknown): string {
  if (typeof body === 'string') return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return String(body);
}

function makeTransport(
  completeResponder: () => Response,
  log: FetchLog,
  putResponder: () => Response = () => new Response(null, { status: 200 })
): EvidenceTransport {
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.endsWith('/evidence/presign')) {
      log.presign++;
      log.order?.push('presign');
      log.bodies.push({ kind: 'presign', body: JSON.parse(bodyText(init?.body)) });
      return jsonResponse(200, PRESIGN_BODY);
    }
    if (url.endsWith('/evidence/complete')) {
      log.complete++;
      log.order?.push('complete');
      log.bodies.push({ kind: 'complete', body: JSON.parse(bodyText(init?.body)) });
      return completeResponder();
    }
    if (method === 'PUT') {
      log.put++;
      log.order?.push('put');
      log.putHeaders.push({ ...(init?.headers as Record<string, string>) });
      log.bodies.push({ kind: 'put', body: init?.body });
      return putResponder();
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  }) as unknown as typeof fetch;

  return {
    baseUrl: 'https://admin.onehook.club/api/p/onehook/gamma/moderation',
    client: createModerationEvidenceClient(
      'https://admin.onehook.club/api/p/onehook/gamma/moderation',
      async () => 'member-id-token',
      fetchHandler(fetchImpl)
    ),
    fetchImpl,
    getToken: async () => 'member-id-token',
    sleep: async () => {},
  };
}

function newLog(order?: string[]): FetchLog {
  return { presign: 0, put: 0, complete: 0, putHeaders: [], bodies: [], ...(order ? { order } : {}) };
}

const okReport = (over: Partial<CreateReportResponse> = {}): CreateReportResponse => ({
  reportId: 'b3f1c2de-4a5b-4c6d-8e9f-0a1b2c3d4e5f',
  severity: 'high',
  evidenceAllowed: true,
  ...over,
});

const baseSubmission = (over: Partial<ReportSubmission> = {}): ReportSubmission => ({
  reportedUserId: 'user-reported-123',
  category: ReportCategory.HARASSMENT,
  details: 'they kept messaging after I asked them to stop',
  alsoBlock: true,
  conversationId: 'match-abc',
  source: 'chat',
  shareEvidence: false,
  ...over,
});

const sampleMessages = (): SourceMessage[] => [
  { messageId: 'm2', sentAtMs: NOW - 1000, senderSide: 'reported', text: 'stop messaging me', franking: fakeFranking('stop messaging me') },
  { messageId: 'm1', sentAtMs: NOW - 2000, senderSide: 'reporter', text: 'hello', franking: fakeFranking('hello') },
];

describe('buildReportBody', () => {
  it('sends identical fields except evidenceOffered', () => {
    const noShare = buildReportBody(baseSubmission({ shareEvidence: false }));
    const share = buildReportBody(baseSubmission({ shareEvidence: true, messages: sampleMessages() }));
    expect(noShare.evidenceOffered).toBe(false);
    expect(share.evidenceOffered).toBe(true);
    const stripEvidence = (b: CreateReportRequest) => ({ ...b, evidenceOffered: undefined });
    expect(stripEvidence(noShare)).toEqual(stripEvidence(share));
  });

  it('omits empty details and includes conversationId', () => {
    const b = buildReportBody(baseSubmission({ details: '   ', conversationId: 'match-xyz' }));
    expect(b.details).toBeUndefined();
    expect(b.conversationId).toBe('match-xyz');
  });
});

describe('submitReport — no evidence', () => {
  it('files the report and never touches the evidence transport', async () => {
    const bodies: CreateReportRequest[] = [];
    const log = newLog();
    const deps: SubmitDeps = {
      createReport: async (b) => {
        bodies.push(b);
        return okReport();
      },
      evidence: makeTransport(() => jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false }), log),
      nowMs: () => NOW,
      certify: fakeCertify(),
    };
    const res = await submitReport(baseSubmission({ source: 'profile', conversationId: undefined, shareEvidence: false }), deps);
    expect(res.evidenceOutcome).toBe('skipped');
    expect(res.blocked).toBe(true);
    expect(res.reportId).toBe('b3f1c2de-4a5b-4c6d-8e9f-0a1b2c3d4e5f');
    expect(bodies[0].evidenceOffered).toBe(false);
    expect(log.presign + log.put + log.complete).toBe(0);
  });
});

describe('submitReport — with evidence', () => {
  it('files the report then presigns, PUTs the exact bytes and completes', async () => {
    const log = newLog();
    const deps: SubmitDeps = {
      createReport: async () => okReport(),
      evidence: makeTransport(() => jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false }), log),
      nowMs: () => NOW,
      certify: fakeCertify(),
    };
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), deps);
    expect(res.evidenceOutcome).toBe('attached');
    expect(log.presign).toBe(1);
    expect(log.put).toBe(1);
    expect(log.complete).toBe(1);
    // PUT carries the SSE-KMS + checksum headers the presign returned.
    expect(log.putHeaders[0]['x-amz-server-side-encryption']).toBe('aws:kms');
    expect(log.putHeaders[0]['x-amz-checksum-sha256']).toBeTruthy();
    expect(log.putHeaders[0]['Authorization']).toBeUndefined();
  });

  it('ignores stale consent for minor-safety reports and never certifies or uploads them', async () => {
    const certify = vi.fn(fakeCertify());
    const log = newLog();
    const deps: SubmitDeps = {
      createReport: async () => okReport({ evidenceAllowed: false }),
      evidence: makeTransport(() => jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false }), log),
      nowMs: () => NOW,
      certify,
    };
    const res = await submitReport(
      baseSubmission({ category: ReportCategory.MINOR_SAFETY, shareEvidence: true, messages: sampleMessages() }),
      deps
    );
    expect(res.evidenceOutcome).toBe('skipped');
    expect(certify).not.toHaveBeenCalled();
    expect(log.presign).toBe(0);
  });

  it('never files a chat report without a conversation ID', async () => {
    const createReport = vi.fn(async () => okReport());
    await expect(submitReport(baseSubmission({ conversationId: undefined, shareEvidence: true }), { createReport }))
      .rejects.toMatchObject({ reason: 'copy_unavailable' });
    expect(createReport).not.toHaveBeenCalled();
  });

  it('surfaces an upload refusal without resubmitting the report', async () => {
    const createReport = vi.fn(async () => okReport({ evidenceAllowed: false }));
    const result = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), {
      createReport, nowMs: () => NOW, certify: fakeCertify(),
    });
    expect(result.evidenceOutcome).toBe('not_allowed');
    expect(createReport).toHaveBeenCalledTimes(1);
  });

  it('leaves the report FILED when the evidence upload fails', async () => {
    const log = newLog();
    const deps: SubmitDeps = {
      createReport: async () => okReport(),
      evidence: makeTransport(
        () => jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false }),
        log,
        () => new Response('denied', { status: 403 }) // PUT fails
      ),
      nowMs: () => NOW,
      certify: fakeCertify(),
    };
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), deps);
    // Report succeeded; evidence failed, non-blocking.
    expect(res.reportId).toBeTruthy();
    expect(res.evidenceOutcome).toBe('failed');
  });
});

describe('completeEvidence — 503 EVIDENCE_FINALIZE_RETRY backoff', () => {
  it('retries the finalize on 503 then succeeds', async () => {
    const log = newLog();
    let n = 0;
    const transport = makeTransport(() => {
      n++;
      if (n <= 2) return jsonResponse(503, { error: { code: 'EVIDENCE_FINALIZE_RETRY', message: 'finalizing', retryable: true } });
      return jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false });
    }, log);
    const sleeps: number[] = [];
    const res = await completeEvidence(
      { ...transport, sleep: async (ms) => void sleeps.push(ms) },
      { reportId: 'r', evidenceId: 'ev_test', messageIds: ['m1'], firstSentAt: NOW - 2000, lastSentAt: NOW },
      { baseDelayMs: 10, maxDelayMs: 100 }
    );
    expect(res.status).toBe('recorded');
    expect(log.complete).toBe(3);
    expect(sleeps).toEqual([10, 20]); // exponential backoff, two retries
  });

  it('gives up after maxRetries and throws', async () => {
    const log = newLog();
    const transport = makeTransport(
      () => jsonResponse(503, { error: { code: 'EVIDENCE_FINALIZE_RETRY', message: 'finalizing', retryable: true } }),
      log
    );
    await expect(
      completeEvidence(
        { ...transport, sleep: async () => {} },
        { reportId: 'r', evidenceId: 'ev_test', messageIds: ['m1'], firstSentAt: NOW, lastSentAt: NOW },
        { maxRetries: 2, baseDelayMs: 1 }
      )
    ).rejects.toBeInstanceOf(EvidenceError);
    expect(log.complete).toBe(3); // first + 2 retries
  });

  it('does NOT retry a non-retryable error', async () => {
    const log = newLog();
    const transport = makeTransport(() => jsonResponse(409, { error: { code: 'EVIDENCE_ALREADY_COMPLETED', message: 'already', retryable: false } }), log);
    await expect(
      completeEvidence(
        { ...transport, sleep: async () => {} },
        { reportId: 'r', evidenceId: 'ev_test', messageIds: ['m1'], firstSentAt: NOW, lastSentAt: NOW }
      )
    ).rejects.toMatchObject({ status: 409, code: 'EVIDENCE_ALREADY_COMPLETED', retryable: false });
    expect(log.complete).toBe(1);
  });

  it('reads the code only from the portal envelope, so a flat {code} is not retried', async () => {
    const log = newLog();
    const transport = makeTransport(() => jsonResponse(503, { code: 'EVIDENCE_FINALIZE_RETRY' }), log);
    const err = await completeEvidence(
      { ...transport, sleep: async () => {} },
      { reportId: 'r', evidenceId: 'ev_test', messageIds: ['m1'], firstSentAt: NOW, lastSentAt: NOW }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EvidenceError);
    expect((err as EvidenceError).code).toBeUndefined();
    expect(log.complete).toBe(1);
  });

  it('carries the envelope message and retryable flag on the error', async () => {
    const log = newLog();
    const transport = makeTransport(
      () => jsonResponse(503, { error: { code: 'EVIDENCE_FINALIZE_RETRY', message: 'please retry', retryable: true } }),
      log
    );
    const err = await completeEvidence(
      { ...transport, sleep: async () => {} },
      { reportId: 'r', evidenceId: 'ev_test', messageIds: ['m1'], firstSentAt: NOW, lastSentAt: NOW },
      { maxRetries: 0 }
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 503, code: 'EVIDENCE_FINALIZE_RETRY', message: 'please retry', retryable: true });
  });
});

describe('submitReport — report failure propagates', () => {
  it('rethrows the report error and emits submit_failed (429 preserved)', async () => {
    const events: { event: string; attrs: Record<string, unknown> }[] = [];
    const err = Object.assign(new Error('rate limited'), { status: 429 });
    const deps: SubmitDeps = {
      createReport: async () => {
        throw err;
      },
      telemetry: ((event: string, attrs: Record<string, unknown>) => events.push({ event, attrs })) as SubmitDeps['telemetry'],
    };
    await expect(submitReport(baseSubmission({ source: 'profile', conversationId: undefined, shareEvidence: false }), deps)).rejects.toBe(err);
    expect(events.some((e) => e.event === 'report.submit_failed')).toBe(true);
  });
});

describe('report telemetry carries no text / user ids', () => {
  it('only ever emits the whitelisted scalar dimensions', async () => {
    const events: { event: string; attrs: Record<string, unknown> }[] = [];
    const log = newLog();
    const deps: SubmitDeps = {
      createReport: async () => okReport(),
      evidence: makeTransport(() => jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false }), log),
      telemetry: ((event: string, attrs: Record<string, unknown>) => events.push({ event, attrs })) as SubmitDeps['telemetry'],
      nowMs: () => NOW,
      certify: fakeCertify(),
    };
    const sub = baseSubmission({
      shareEvidence: true,
      messages: sampleMessages(),
      details: 'SECRET free text that must never leave the device',
      reportedUserId: 'user-reported-123',
    });
    await submitReport(sub, deps);

    expect(events.length).toBeGreaterThan(0);
    const allowed = new Set(['event', 'category', 'source', 'evidence']);
    for (const { attrs } of events) {
      for (const [k, v] of Object.entries(attrs)) {
        expect(allowed.has(k)).toBe(true);
        // no value is free text, the reported user id, or message content
        expect(v).not.toBe(sub.details);
        expect(v).not.toBe(sub.reportedUserId);
        if (typeof v === 'string') expect(v).not.toContain('hello');
      }
    }
    // the submit + upload success were both reported
    expect(events.map((e) => e.event)).toContain('report.submit_with_evidence');
    expect(events.map((e) => e.event)).toContain('report.evidence_upload_succeeded');
  });
});

// ── Message franking: certified evidence (bundle v2) ────────────────────────────────────────────────

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const recorded = () => jsonResponse(200, { evidenceId: 'ev_test', status: 'recorded', idempotent: false });

describe('submitReport — certified evidence reproduces the portal golden fixture', () => {
  it('bundle-basic: certify → ReportMember → presign / PUT / complete, byte for byte', async () => {
    const fx = loadEvidenceFixture('bundle-basic.json');
    const order: string[] = [];
    const log = newLog(order);
    const calls: CertifyCall[] = [];
    const messages: SourceMessage[] = [
      { messageId: 'msg-0002', sentAtMs: fx.items[1].sentAt, senderSide: 'reported', text: fx.items[1].text, franking: fakeFranking(fx.items[1].text) },
      { messageId: 'msg-0001', sentAtMs: fx.items[0].sentAt, senderSide: 'reporter', text: fx.items[0].text, franking: fakeFranking(fx.items[0].text) },
    ];
    const deps: SubmitDeps = {
      certify: async (req) => {
        calls.push(req as CertifyCall);
        order.push('certify');
        return { certificate: fx.input.certificates[0], expiresAt: fx.verifyAt + 3_000_000, items: fx.items, $metadata: {} };
      },
      createReport: async (body) => {
        order.push(`report:${body.alsoBlock ? 'block' : 'noblock'}`);
        return okReport({ reportId: fx.input.reportId });
      },
      evidence: makeTransport(recorded, log),
      nowMs: () => fx.verifyAt,
    };
    const res = await submitReport(
      baseSubmission({ shareEvidence: true, alsoBlock: true, conversationId: fx.input.conversationId, messages }),
      deps
    );

    expect(res.evidenceOutcome).toBe('attached');
    // The order fix: certification happens BEFORE ReportMember (which blocks and releases the match).
    expect(order).toEqual(['certify', 'report:block', 'presign', 'put', 'complete']);
    // Proofs oldest first, purpose report, for the conversation.
    expect(calls).toHaveLength(1);
    expect(calls[0].matchId).toBe(fx.input.conversationId);
    expect(calls[0].purpose).toBe('report');
    expect(calls[0].proofs.map((p) => [p.messageId, p.timestamp])).toEqual([
      ['msg-0001', fx.items[0].sentAt],
      ['msg-0002', fx.items[1].sentAt],
    ]);
    // Presign: exactly the fixture's body (messageCount = the certified items).
    expect(log.bodies[0]).toEqual({ kind: 'presign', body: fx.presign });
    // PUT: exactly the canonical v2 bytes.
    expect(toHex(log.bodies[1].body as Uint8Array)).toBe(fx.canonicalBytesHex);
    // Complete: exactly the certified ids and their first / last sentAt.
    expect(log.bodies[2]).toEqual({ kind: 'complete', body: { ...fx.complete, evidenceId: 'ev_test' } });
  });

  it('without alsoBlock the order is the same: certify first', async () => {
    const order: string[] = [];
    const deps: SubmitDeps = {
      certify: fakeCertify([], order),
      createReport: async () => {
        order.push('report');
        return okReport();
      },
      evidence: makeTransport(recorded, newLog(order)),
      nowMs: () => NOW,
    };
    await submitReport(baseSubmission({ shareEvidence: true, alsoBlock: false, messages: sampleMessages() }), deps);
    expect(order).toEqual(['certify:report:2', 'report', 'presign', 'put', 'complete']);
  });

  it('requires consent before certifying, filing or blocking anyone', async () => {
    const certify = vi.fn(fakeCertify());
    const createReport = vi.fn(async () => okReport());
    await expect(submitReport(baseSubmission({ shareEvidence: false, messages: sampleMessages() }), {
      certify, createReport, nowMs: () => NOW,
    })).rejects.toMatchObject({ reason: 'consent_required' });
    expect(certify).not.toHaveBeenCalled();
    expect(createReport).not.toHaveBeenCalled();
  });

  it('only verifiable messages are certified and an empty copy prevents filing', async () => {
    const calls: CertifyCall[] = [];
    const log = newLog();
    const res = await submitReport(
      baseSubmission({
        shareEvidence: true,
        messages: [
          { messageId: 'old', sentAtMs: NOW - 5000, senderSide: 'reported', text: 'sent before franking' },
          ...sampleMessages(),
        ],
      }),
      { certify: fakeCertify(calls), createReport: async () => okReport(), evidence: makeTransport(recorded, log), nowMs: () => NOW }
    );
    expect(res.evidenceOutcome).toBe('attached');
    expect(calls[0].proofs.map((p) => p.messageId)).toEqual(['m1', 'm2']);
    expect((log.bodies[2].body as { messageIds: string[] }).messageIds).toEqual(['m1', 'm2']);

    const createReport = vi.fn(async () => okReport());
    await expect(submitReport(
      baseSubmission({ shareEvidence: true, messages: [{ messageId: 'old', sentAtMs: NOW, senderSide: 'reported', text: 'x' }] }),
      { certify: fakeCertify(), createReport, evidence: makeTransport(recorded, newLog()), nowMs: () => NOW }
    )).rejects.toMatchObject({ reason: 'copy_unavailable' });
    expect(createReport).not.toHaveBeenCalled();
  });

  it('certifies 120 messages in chunks of 50 and bundles the certificates in certification order', async () => {
    const calls: CertifyCall[] = [];
    const log = newLog();
    const messages: SourceMessage[] = Array.from({ length: 120 }, (_, i) => ({
      messageId: `m${String(i).padStart(3, '0')}`,
      sentAtMs: NOW - (120 - i) * 1000,
      senderSide: i % 2 ? 'reported' : 'reporter',
      text: `message ${i}`,
      franking: fakeFranking(`message ${i}`),
    }));
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages }), {
      certify: fakeCertify(calls),
      createReport: async () => okReport(),
      evidence: makeTransport(recorded, log),
      nowMs: () => NOW,
    });
    expect(res.evidenceOutcome).toBe('attached');
    expect(calls.map((c) => c.proofs.length)).toEqual([50, 50, 20]);
    expect(calls.flatMap((c) => c.proofs.map((p) => p.messageId))).toEqual(messages.map((m) => m.messageId));
    const bundle = JSON.parse(new TextDecoder().decode(log.bodies[1].body as Uint8Array));
    expect(bundle.v).toBe(2);
    expect(Object.keys(bundle)).toEqual(['v', 'reportId', 'conversationId', 'window', 'certificates']);
    expect(bundle.certificates.map((c: string) => c.slice(-5))).toEqual(['c2ln1', 'c2ln2', 'c2ln3']);
    expect((log.bodies[0].body as { messageCount: number }).messageCount).toBe(120);
    const complete = log.bodies[2].body as { messageIds: string[]; firstSentAt: number; lastSentAt: number };
    expect(complete.messageIds).toHaveLength(120);
    expect(complete.firstSentAt).toBe(NOW - 120_000);
    expect(complete.lastSentAt).toBe(NOW - 1000);
  });

  it('keeps only the newest 200 verifiable messages of the window', async () => {
    const calls: CertifyCall[] = [];
    const messages: SourceMessage[] = Array.from({ length: 230 }, (_, i) => ({
      messageId: `m${String(i).padStart(3, '0')}`,
      sentAtMs: NOW - (230 - i) * 1000,
      senderSide: 'reporter',
      text: `message ${i}`,
      franking: fakeFranking(`message ${i}`),
    }));
    await submitReport(baseSubmission({ shareEvidence: true, messages }), {
      certify: fakeCertify(calls),
      createReport: async () => okReport(),
      evidence: makeTransport(recorded, newLog()),
      nowMs: () => NOW,
    });
    const ids = calls.flatMap((c) => c.proofs.map((p) => p.messageId));
    expect(ids).toHaveLength(200);
    expect(ids[0]).toBe('m030');
    expect(calls.map((c) => c.proofs.length)).toEqual([50, 50, 50, 50]);
  });

  it('PROOF_INVALID drops that message and retries once; the bundle has only the certified ones', async () => {
    const calls: CertifyCall[] = [];
    const inner = fakeCertify();
    let first = true;
    const certify = async (req: CertifyCall) => {
      calls.push(JSON.parse(JSON.stringify(req)));
      if (first) {
        first = false;
        throw new CertifyMessagesBadRequestError({
          $metadata: { httpStatusCode: 400 },
          message: 'proof invalid',
          error: 'proof invalid',
          code: 'PROOF_INVALID',
          index: 0,
        });
      }
      return inner(req);
    };
    const log = newLog();
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), {
      certify,
      createReport: async () => okReport(),
      evidence: makeTransport(recorded, log),
      nowMs: () => NOW,
    });
    expect(res.evidenceOutcome).toBe('attached');
    expect(calls.map((c) => c.proofs.map((p) => p.messageId))).toEqual([['m1', 'm2'], ['m2']]);
    expect((log.bodies[2].body as { messageIds: string[] }).messageIds).toEqual(['m2']);
  });

  it('400 EVIDENCE_CERTIFICATE_INVALID certifies again once and uploads a new bundle', async () => {
    const calls: CertifyCall[] = [];
    let completes = 0;
    const log = newLog();
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), {
      certify: fakeCertify(calls),
      createReport: async () => okReport(),
      evidence: makeTransport(() => {
        completes += 1;
        return completes === 1
          ? jsonResponse(400, { error: { code: 'EVIDENCE_CERTIFICATE_INVALID', message: 'expired', retryable: false } })
          : recorded();
      }, log),
      nowMs: () => NOW,
    });
    expect(res.evidenceOutcome).toBe('attached');
    expect(calls).toHaveLength(2);
    expect([log.presign, log.put, log.complete]).toEqual([2, 2, 2]);
    const first = new TextDecoder().decode(log.bodies[1].body as Uint8Array);
    const second = new TextDecoder().decode(log.bodies[4].body as Uint8Array);
    expect(second).not.toBe(first);
  });

  it('a second EVIDENCE_CERTIFICATE_INVALID gives up: the report is filed, Retry is offered', async () => {
    const calls: CertifyCall[] = [];
    const log = newLog();
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), {
      certify: fakeCertify(calls),
      createReport: async () => okReport(),
      evidence: makeTransport(
        () => jsonResponse(400, { error: { code: 'EVIDENCE_CERTIFICATE_INVALID', message: 'bad', retryable: false } }),
        log
      ),
      nowMs: () => NOW,
    });
    expect(res.reportId).toBeTruthy();
    expect(res.evidenceOutcome).toBe('failed');
    expect(calls).toHaveLength(2);
    expect(log.complete).toBe(2);
  });

  it('503 EVIDENCE_CERTIFICATE_KEYS_UNAVAILABLE (retryable) retries the complete', async () => {
    let completes = 0;
    const log = newLog();
    const res = await submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), {
      certify: fakeCertify(),
      createReport: async () => okReport(),
      evidence: makeTransport(() => {
        completes += 1;
        return completes === 1
          ? jsonResponse(503, { error: { code: 'EVIDENCE_CERTIFICATE_KEYS_UNAVAILABLE', message: 'keys', retryable: true } })
          : recorded();
      }, log),
      evidenceRetry: { baseDelayMs: 1 },
      nowMs: () => NOW,
    });
    expect(res.evidenceOutcome).toBe('attached');
    expect([log.presign, log.put, log.complete]).toEqual([1, 1, 2]);
  });

  it('leaves the chat and report untouched if verification fails', async () => {
    for (const failure of [
      Object.assign(new Error('unavailable'), { $metadata: { httpStatusCode: 503 } }),
      new ForbiddenError({ $metadata: { httpStatusCode: 403 }, message: 'no', error: 'no', code: 'NOT_A_PARTICIPANT' }),
    ]) {
      const createReport = vi.fn(async () => okReport());
      await expect(submitReport(baseSubmission({ shareEvidence: true, messages: sampleMessages() }), {
        certify: async () => { throw failure; },
        createReport,
        nowMs: () => NOW,
      })).rejects.toMatchObject({ reason: 'copy_unavailable' });
      expect(createReport).not.toHaveBeenCalled();
    }
  });
});
