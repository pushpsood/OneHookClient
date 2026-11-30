/**
 * The moderation portal's golden evidence fixtures (bundle version 2, message certificates), read from
 * the INSTALLED `saha-equation-admin-portal-client` package (`contract-fixtures/moderation/`), never
 * from a copy in this repo.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { CertifiedMessage } from 'onehook-api-client';

export interface EvidenceFixture {
  note: string;
  reporterSubject: string;
  verifyAt: number;
  input: { reportId: string; conversationId: string; certificates: string[] };
  items: CertifiedMessage[];
  presign: { reportId: string; sizeBytes: number; sha256: string; messageCount: number; includesMedia: boolean };
  complete: { reportId: string; messageIds: string[]; firstSentAt: number; lastSentAt: number };
  bundle: Record<string, unknown>;
  canonical: string;
  canonicalByteLength: number;
  canonicalBytesHex: string;
  sha256Hex: string;
  sha256Base64: string;
}

const require = createRequire(import.meta.url);

/** `<package>/contract-fixtures/moderation` of the installed portal SDK. */
export const EVIDENCE_FIXTURE_DIR = join(
  dirname(require.resolve('saha-equation-admin-portal-client/package.json')),
  'contract-fixtures',
  'moderation'
);

export function loadEvidenceFixtures(): { name: string; fx: EvidenceFixture }[] {
  return readdirSync(EVIDENCE_FIXTURE_DIR)
    .filter((f) => f.startsWith('bundle-') && f.endsWith('.json'))
    .sort()
    .map((name) => ({ name, fx: JSON.parse(readFileSync(join(EVIDENCE_FIXTURE_DIR, name), 'utf8')) as EvidenceFixture }));
}

export function loadEvidenceFixture(name: string): EvidenceFixture {
  return JSON.parse(readFileSync(join(EVIDENCE_FIXTURE_DIR, name), 'utf8')) as EvidenceFixture;
}

/** The items a certificate holds (its JWS payload), for fake `CertifyMessages` answers. */
export function certificateItems(jws: string): CertifiedMessage[] {
  const payload = JSON.parse(Buffer.from(jws.split('.')[1], 'base64url').toString('utf8')) as { items: CertifiedMessage[] };
  return payload.items;
}
