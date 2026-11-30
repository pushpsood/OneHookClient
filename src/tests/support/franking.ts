/**
 * Test helpers for message franking (OneHookBackend/docs/message-franking.md).
 *
 * The shared vectors are read from the INSTALLED `onehook-api-client` package
 * (`fixtures/message-franking-vectors.json`), never from a copy in this repo, so the web app is checked
 * against exactly what the backend published.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { FrankingMaterial } from '../../lib/message-franking';

export interface CommitmentCase {
  id: string;
  description: string;
  matchId: string;
  senderId: string;
  contentKeyBase64: string;
  plaintextBase64: string;
  plaintextByteLength: number;
  frankingKeyBase64Url: string;
  commitmentBase64Url: string;
}

export interface MutationCase {
  caseId: string;
  change: string;
  plaintextBase64: string;
  commitmentBase64Url: string;
}

export interface BindingCase {
  caseId: string;
  change: string;
  senderId: string;
  matchId: string;
  commitmentBase64Url: string;
}

export interface RenderingCase {
  description: string;
  plaintextBase64: string;
  text: string;
}

/** A live location certified with and without its latest update (message-franking.md §6a). */
export interface LiveRenderingCase {
  description: string;
  messagePlaintextBase64: string;
  updatePlaintextBase64: string | null;
  text: string;
  positionAt: number | null;
}

export interface FrankingVectors {
  version: number;
  label: string;
  commitments: CommitmentCase[];
  mutations: MutationCase[];
  binding: BindingCase[];
  renderings: RenderingCase[];
  liveRenderings: LiveRenderingCase[];
}

const require = createRequire(import.meta.url);

/** Absolute path of the vectors inside the installed `onehook-api-client`. */
export const FRANKING_VECTORS_PATH = require.resolve('onehook-api-client/fixtures/message-franking-vectors.json');

export function loadFrankingVectors(): FrankingVectors {
  return JSON.parse(readFileSync(FRANKING_VECTORS_PATH, 'utf8')) as FrankingVectors;
}

export function base64ToBytes(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'));
}

/** Franking material for UI tests that never reach a real Chat service (any 32-byte key will do). */
export function fakeFranking(text: string): FrankingMaterial {
  return { plaintext: new TextEncoder().encode(text), frankingKey: new Uint8Array(32).fill(7) };
}

/** One `CertifyMessages` call a fake recorded. */
export interface CertifyCall {
  matchId: string;
  purpose: string;
  proofs: Array<{
    messageId: string;
    timestamp: number;
    plaintext: string;
    frankingKey: string;
    liveUpdate?: { plaintext: string; frankingKey: string };
  }>;
}

/**
 * A fake `CertifyMessages` for flow tests: certifies every proof as a text item (its decoded bytes),
 * with a JWS-shaped certificate whose payload holds the items, and records the call.
 */
export function fakeCertify(calls: CertifyCall[] = [], order?: string[]) {
  let n = 0;
  return async (request: CertifyCall) => {
    calls.push(request);
    order?.push(`certify:${request.purpose}:${request.proofs.length}`);
    n += 1;
    const items = request.proofs.map((p) => ({
      messageId: p.messageId,
      sentAt: p.timestamp,
      sender: 'self' as const,
      kind: 'text' as const,
      text: Buffer.from(p.plaintext, 'base64').toString('utf8'),
    }));
    const payload = Buffer.from(JSON.stringify({ purpose: request.purpose, n, items })).toString('base64url');
    return { certificate: `eyJhbGciOiJFUzI1NiJ9.${payload}.c2ln${n}`, expiresAt: 1, items, $metadata: {} };
  };
}
