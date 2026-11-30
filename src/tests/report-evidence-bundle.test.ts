/**
 * Canonical evidence-bundle encoder, version 2 — golden-vector parity (OneHook moderation with message
 * franking, OneHookBackend docs/message-franking.md §8).
 *
 * The web encoder MUST reproduce the portal reference's `canonical`, `canonicalBytesHex`,
 * `sha256Hex` and `sha256Base64` byte-for-byte for every contract fixture, or the SHA-256 the
 * client declares at presign won't match what the portal recomputes on complete and the admin viewer
 * recomputes on read. The fixtures are read from the installed `saha-equation-admin-portal-client`.
 */
import { describe, it, expect } from 'vitest';
import {
  BUNDLE_VERSION,
  EVIDENCE_WINDOW,
  buildBundle,
  canonicalString,
  canonicalByteLength,
  canonicalBytes,
  bundleSha256Hex,
  bundleSha256Base64,
  hexToBase64,
  escapeCanonicalString,
} from '../features/moderation/report/evidence-bundle';
import { EVIDENCE_FIXTURE_DIR, certificateItems, loadEvidenceFixtures } from './support/evidence-fixtures';

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

describe('canonical evidence bundle v2 — golden fixtures from saha-equation-admin-portal-client', () => {
  const fixtures = loadEvidenceFixtures();

  it('reads every bundle fixture from the installed portal SDK', () => {
    expect(EVIDENCE_FIXTURE_DIR).toMatch(/node_modules\/saha-equation-admin-portal-client\/contract-fixtures\/moderation$/);
    expect(fixtures.map((f) => f.name)).toEqual(['bundle-basic.json', 'bundle-escaping.json', 'bundle-kinds.json']);
  });

  for (const { name, fx } of fixtures) {
    describe(name, () => {
      it('is version 2 with the certificates and no plain-text messages', () => {
        expect(fx.bundle.v).toBe(BUNDLE_VERSION);
        expect(Object.keys(fx.bundle)).toEqual(['v', 'reportId', 'conversationId', 'window', 'certificates']);
        expect(fx.bundle.window).toEqual(EVIDENCE_WINDOW);
      });
      it('reproduces the bundle object', () => {
        expect(buildBundle(fx.input)).toEqual(fx.bundle);
      });
      it('reproduces the canonical string', () => {
        expect(canonicalString(fx.input)).toBe(fx.canonical);
      });
      it('reproduces the canonical byte length', () => {
        expect(canonicalByteLength(fx.input)).toBe(fx.canonicalByteLength);
        expect(fx.presign.sizeBytes).toBe(fx.canonicalByteLength);
      });
      it('reproduces the canonical bytes (hex)', () => {
        expect(toHex(canonicalBytes(fx.input))).toBe(fx.canonicalBytesHex);
      });
      it('reproduces sha256Hex', async () => {
        expect(await bundleSha256Hex(fx.input)).toBe(fx.sha256Hex);
        expect(fx.presign.sha256).toBe(fx.sha256Hex);
      });
      it('reproduces sha256Base64', async () => {
        expect(await bundleSha256Base64(fx.input)).toBe(fx.sha256Base64);
      });
      it('hexToBase64(sha256Hex) === sha256Base64', () => {
        expect(hexToBase64(fx.sha256Hex)).toBe(fx.sha256Base64);
      });
      it('presign messageCount and complete messageIds are the certified items', () => {
        const items = fx.input.certificates.flatMap(certificateItems);
        expect(items).toEqual(fx.items);
        expect(fx.presign.messageCount).toBe(items.length);
        expect(fx.complete.messageIds).toEqual(items.map((i) => i.messageId));
      });
    });
  }

  it('keeps the certificates in certification order (never re-sorted)', () => {
    const kinds = fixtures.find((f) => f.name === 'bundle-kinds.json')!.fx;
    expect(kinds.input.certificates).toHaveLength(2);
    const reversed = { ...kinds.input, certificates: [...kinds.input.certificates].reverse() };
    expect(canonicalString(reversed)).not.toBe(kinds.canonical);
  });
});

describe('canonical string escaping', () => {
  it('escapes only " and \\\\ and control chars; leaves /, DEL and non-ASCII raw', () => {
    expect(escapeCanonicalString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(escapeCanonicalString('tab\tnl\ncr\rbs\bff\f')).toBe('"tab\\tnl\\ncr\\rbs\\bff\\f"');
    expect(escapeCanonicalString('\u0000\u001f')).toBe('"\\u0000\\u001f"');
    // slash, DEL (0x7f) and non-ASCII are NOT escaped
    expect(escapeCanonicalString('/\u007f😀café')).toBe('"/\u007f😀café"');
  });
});
