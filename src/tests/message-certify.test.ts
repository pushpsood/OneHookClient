/**
 * CertifyMessages (OneHookBackend/docs/message-franking.md §6, §9) through lib/message-certify.ts, with
 * errors as the generated SDK raises them and `callSdk` hands them on (ApiError, SDK exception as
 * details): proofs, chunks of 50, PROOF_INVALID (+index: drop, retry once), RESTRICTED_BY_PARTNER,
 * NOT_A_PARTICIPANT, 503, and what counts as certifiable.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  CertifyMessagesBadRequestError,
  ForbiddenError,
  ServiceUnavailableError,
  type CertifyMessagesRequest,
} from 'onehook-api-client';
import { toApiError } from '../api/sdk-client';
import {
  CERTIFY_CHUNK_SIZE,
  CertificatePurpose,
  certifiableMessage,
  certifyMessages,
  isCertifyError,
  messageProof,
  type CertifiableMessage,
} from '../lib/message-certify';
import { fakeFranking } from './support/franking';

const message = (i: number): CertifiableMessage => ({
  messageId: `m${i}`,
  timestamp: 1_000 + i,
  franking: fakeFranking(`text ${i}`),
});

const ok = (req: CertifyMessagesRequest) => ({
  $metadata: {},
  certificate: `h.${req.proofs.map((p) => p.messageId).join('-')}.s`,
  expiresAt: 9,
  items: req.proofs.map((p) => ({ messageId: p.messageId, sentAt: p.timestamp, sender: 'self' as const, kind: 'text' as const, text: 'x' })),
});

const proofInvalid = (index: number) =>
  toApiError(
    new CertifyMessagesBadRequestError({
      $metadata: { httpStatusCode: 400 },
      message: 'proof',
      error: 'proof',
      code: 'PROOF_INVALID',
      index,
    })
  );
const forbidden = (code: string) =>
  toApiError(new ForbiddenError({ $metadata: { httpStatusCode: 403 }, message: code, error: code, code }));

describe('proofs', () => {
  it('plaintext is standard base64 with padding; the franking key unpadded base64url', () => {
    const proof = messageProof({
      messageId: 'a',
      timestamp: 5,
      franking: { plaintext: new Uint8Array([0xef, 0xbb, 0xbf, 0x0d, 0x0a]), frankingKey: new Uint8Array(32).fill(0xfb) },
    });
    expect(proof).toEqual({ messageId: 'a', timestamp: 5, plaintext: '77u/DQo=', frankingKey: '-_v7'.repeat(10) + '-_s' });
  });

  it('certifiable: verifiable, with the bytes, settled and decryptable', () => {
    const franking = fakeFranking('x');
    expect(certifiableMessage({ messageId: 'a', timestamp: 1, verifiable: true, franking, status: 'READ' })).toEqual({
      messageId: 'a',
      timestamp: 1,
      franking,
    });
    expect(certifiableMessage({ messageId: 'a', timestamp: 1, verifiable: false, franking })).toBeNull();
    expect(certifiableMessage({ messageId: 'a', timestamp: 1, verifiable: true })).toBeNull();
    expect(certifiableMessage({ messageId: 'a', timestamp: 1, verifiable: true, franking, status: 'SENDING' })).toBeNull();
    expect(certifiableMessage({ messageId: 'a', timestamp: 1, verifiable: true, franking, status: 'FAILED' })).toBeNull();
    expect(certifiableMessage({ messageId: 'a', timestamp: 1, verifiable: true, franking, undecryptable: true })).toBeNull();
  });
});

describe('certifyMessages', () => {
  it('certifies in chunks of 50, keeping the order, one certificate per chunk', async () => {
    const certify = vi.fn(async (req: CertifyMessagesRequest) => ok(req));
    const all = Array.from({ length: 101 }, (_, i) => message(i));
    const out = await certifyMessages('match-1', CertificatePurpose.REPORT, all, { certify });
    expect(CERTIFY_CHUNK_SIZE).toBe(50);
    expect(certify.mock.calls.map((c) => [c[0].matchId, c[0].purpose, c[0].proofs.length])).toEqual([
      ['match-1', 'report', 50],
      ['match-1', 'report', 50],
      ['match-1', 'report', 1],
    ]);
    expect(out.certificates).toHaveLength(3);
    expect(out.items.map((i) => i.messageId)).toEqual(all.map((m) => m.messageId));
    expect(out.dropped).toEqual([]);
  });

  it('PROOF_INVALID with an index drops that message and retries the chunk once', async () => {
    const certify = vi.fn(async (req: CertifyMessagesRequest) => ok(req)).mockRejectedValueOnce(proofInvalid(1));
    const out = await certifyMessages('m', CertificatePurpose.MR_ONEHOOK, [message(0), message(1), message(2)], { certify });
    expect(certify.mock.calls.map((c) => c[0].proofs.map((p) => p.messageId))).toEqual([
      ['m0', 'm1', 'm2'],
      ['m0', 'm2'],
    ]);
    expect(out.dropped).toEqual(['m1']);
    expect(out.items.map((i) => i.messageId)).toEqual(['m0', 'm2']);
  });

  it('a second PROOF_INVALID in the chunk stops with PROOF_INVALID', async () => {
    const certify = vi.fn().mockRejectedValueOnce(proofInvalid(0)).mockRejectedValueOnce(proofInvalid(0));
    const err = await certifyMessages('m', CertificatePurpose.MR_ONEHOOK, [message(0), message(1)], { certify }).catch((e) => e);
    expect(isCertifyError(err, 'PROOF_INVALID')).toBe(true);
    expect(err.dropped).toEqual(['m0']);
    expect(certify).toHaveBeenCalledTimes(2);
  });

  it('a single message that does not verify leaves nothing to certify', async () => {
    const certify = vi.fn().mockRejectedValueOnce(proofInvalid(0));
    const out = await certifyMessages('m', CertificatePurpose.MR_ONEHOOK, [message(0)], { certify });
    expect(out).toEqual({ certificates: [], items: [], dropped: ['m0'] });
  });

  it.each([
    ['RESTRICTED_BY_PARTNER', forbidden('RESTRICTED_BY_PARTNER')],
    ['NOT_A_PARTICIPANT', forbidden('NOT_A_PARTICIPANT')],
    [
      'UNAVAILABLE',
      toApiError(new ServiceUnavailableError({ $metadata: { httpStatusCode: 503 }, message: 'kms', error: 'kms', code: 'SERVICE_UNAVAILABLE' })),
    ],
    ['UNAVAILABLE', toApiError(new TypeError('Failed to fetch'))],
  ])('%s stops the certification', async (code, error) => {
    const certify = vi.fn().mockRejectedValue(error);
    const err = await certifyMessages('m', CertificatePurpose.MR_ONEHOOK, [message(0)], { certify }).catch((e) => e);
    expect(isCertifyError(err, code as 'UNAVAILABLE')).toBe(true);
    expect(certify).toHaveBeenCalledTimes(1);
  });

  it('a PROOF_INVALID without a usable index is not retried', async () => {
    const certify = vi.fn().mockRejectedValue(proofInvalid(7));
    const err = await certifyMessages('m', CertificatePurpose.REPORT, [message(0)], { certify }).catch((e) => e);
    expect(isCertifyError(err, 'PROOF_INVALID')).toBe(true);
    expect(certify).toHaveBeenCalledTimes(1);
  });

  it('nothing to certify makes no call', async () => {
    const certify = vi.fn();
    expect(await certifyMessages('m', CertificatePurpose.REPORT, [], { certify })).toEqual({ certificates: [], items: [], dropped: [] });
    expect(certify).not.toHaveBeenCalled();
  });
});
