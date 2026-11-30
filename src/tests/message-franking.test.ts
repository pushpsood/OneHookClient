import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Message franking, web (OneHookBackend/docs/message-franking.md §3 to §5).
 *
 *  - Every `commitments`, `mutations` and `binding` vector of the shared fixture, read from the
 *    INSTALLED onehook-api-client package (`fixtures/message-franking-vectors.json`).
 *  - The storage round trip for every `commitments` case through the app's real path: seal with the
 *    case's content key (`ChatEncryptionManager.sealMessage`), open on the recipient's device
 *    (`ChatEncryptionManager.openMessage` with keys reloaded from IndexedDB, then `openInboundMessage`
 *    and `inboundMessageView`, the functions the chat hook uses), keep the message in the chat's store,
 *    reload it, and build the proof (`certifiableMessage` + `messageProof`, what CertifyMessages gets):
 *    the bytes and the commitment must be the fixture's, byte for byte.
 *  - The byte-preservation traps the web is prone to: TextDecoder's BOM stripping and JSON round trips.
 */

const api = vi.hoisted(() => ({
  registerDevice: vi.fn(),
  getSelfDevices: vi.fn(),
  getPeerDevices: vi.fn(),
  getHistoryState: vi.fn(),
  putHistoryWrap: vi.fn(),
  establishHistoryEpoch: vi.fn(),
}));
vi.mock('../api/chat', () => ({ ChatApi: api }));

import { ChatEncryptionManager, resetSharedEncryptionState } from '../lib/chat-encryption';
import { inboundMessageView, openInboundMessage } from '../lib/chat-inbound';
import { openV2, sealV2, decryptV2, deviceTargetId } from '../lib/chat-wire-v2';
import {
  computeCommitment,
  constantTimeEqual,
  deriveFrankingKey,
  fromBase64Url,
  frankMessage,
  sha256Base64Url,
  toBase64Url,
  verifyCommitment,
} from '../lib/message-franking';
import { certifiableMessage, messageProof } from '../lib/message-certify';
import { messageText } from '../lib/chat-message-text';
import type { ChatMessageExtended } from '../api/chat';
import type { ChatMessageView } from '../types';
import { FRANKING_VECTORS_PATH, base64ToBytes, loadFrankingVectors } from './support/franking';

const vectors = loadFrankingVectors();
const caseById = new Map(vectors.commitments.map((c) => [c.id, c]));

describe('the shared vectors come from the installed onehook-api-client', () => {
  it('reads fixtures/message-franking-vectors.json from node_modules', () => {
    expect(FRANKING_VECTORS_PATH).toMatch(/node_modules\/onehook-api-client\/fixtures\/message-franking-vectors\.json$/);
    expect(vectors.label).toBe('onehook/franking/v1');
    expect(vectors.commitments).toHaveLength(15);
    expect(vectors.mutations.length).toBeGreaterThan(0);
    expect(vectors.binding.length).toBeGreaterThan(0);
  });
});

describe('commitments vectors', () => {
  it.each(vectors.commitments.map((c) => [c.id, c] as const))('%s: franking key and commitment match', async (_id, c) => {
    const contentKey = base64ToBytes(c.contentKeyBase64);
    const plaintext = base64ToBytes(c.plaintextBase64);
    expect(plaintext.length).toBe(c.plaintextByteLength);

    const frankingKey = await deriveFrankingKey(contentKey);
    expect(toBase64Url(frankingKey)).toBe(c.frankingKeyBase64Url);
    const commitment = await computeCommitment(frankingKey, c.matchId, c.senderId, plaintext);
    expect(commitment).toBe(c.commitmentBase64Url);
    expect(commitment).toHaveLength(43);

    const sent = await frankMessage(contentKey, c.matchId, c.senderId, plaintext);
    expect(sent.commitment).toBe(c.commitmentBase64Url);

    const verified = await verifyCommitment({
      contentKey,
      matchId: c.matchId,
      senderId: c.senderId,
      plaintext,
      commitment: c.commitmentBase64Url,
    });
    expect(verified).not.toBeNull();
    expect(Buffer.from(verified!.plaintext).toString('base64')).toBe(c.plaintextBase64);
    expect(toBase64Url(verified!.frankingKey)).toBe(c.frankingKeyBase64Url);
  });
});

describe('mutations vectors: a normalised plaintext does NOT match', () => {
  it.each(vectors.mutations.map((m) => [`${m.caseId}: ${m.change}`, m] as const))('%s', async (_name, m) => {
    const original = caseById.get(m.caseId)!;
    const contentKey = base64ToBytes(original.contentKeyBase64);
    const mutated = base64ToBytes(m.plaintextBase64);
    const frankingKey = await deriveFrankingKey(contentKey);

    const commitment = await computeCommitment(frankingKey, original.matchId, original.senderId, mutated);
    expect(commitment).toBe(m.commitmentBase64Url);
    expect(commitment).not.toBe(original.commitmentBase64Url);
    // The receive path rejects it: the message would display but not be verifiable.
    expect(
      await verifyCommitment({
        contentKey,
        matchId: original.matchId,
        senderId: original.senderId,
        plaintext: mutated,
        commitment: original.commitmentBase64Url,
      })
    ).toBeNull();
  });
});

describe('binding vectors: another sender or match does NOT match', () => {
  it.each(vectors.binding.map((b) => [`${b.caseId}: ${b.change}`, b] as const))('%s', async (_name, b) => {
    const original = caseById.get(b.caseId)!;
    const contentKey = base64ToBytes(original.contentKeyBase64);
    const plaintext = base64ToBytes(original.plaintextBase64);
    const frankingKey = await deriveFrankingKey(contentKey);

    const commitment = await computeCommitment(frankingKey, b.matchId, b.senderId, plaintext);
    expect(commitment).toBe(b.commitmentBase64Url);
    expect(commitment).not.toBe(original.commitmentBase64Url);
    expect(
      await verifyCommitment({
        contentKey,
        matchId: b.matchId,
        senderId: b.senderId,
        plaintext,
        commitment: original.commitmentBase64Url,
      })
    ).toBeNull();
  });
});

describe('renderings vectors: the web T(m) is the text Chat certifies', () => {
  it.each(vectors.renderings.map((r) => [r.description, r] as const))('%s', (_d, r) => {
    const plaintext = new TextDecoder('utf-8', { ignoreBOM: true }).decode(base64ToBytes(r.plaintextBase64));
    expect(messageText(plaintext)).toBe(r.text);
  });
});

describe('verifyCommitment', () => {
  const c = vectors.commitments[0];
  const contentKey = base64ToBytes(c.contentKeyBase64);
  const plaintext = base64ToBytes(c.plaintextBase64);

  it.each([
    ['missing', undefined],
    ['null', null],
    ['too short', c.commitmentBase64Url.slice(1)],
    ['padded', `${c.commitmentBase64Url}=`],
    ['standard base64 alphabet', c.commitmentBase64Url.replace(/-/g, '+').replace(/_/g, '/') + '+'],
  ])('a %s commitment is not verifiable', async (_name, commitment) => {
    expect(
      await verifyCommitment({ contentKey, matchId: c.matchId, senderId: c.senderId, plaintext, commitment })
    ).toBeNull();
  });

  it('constantTimeEqual compares whole byte strings', () => {
    const a = fromBase64Url(c.commitmentBase64Url);
    expect(constantTimeEqual(a, new Uint8Array(a))).toBe(true);
    const b = new Uint8Array(a);
    b[31] ^= 1;
    expect(constantTimeEqual(a, b)).toBe(false);
    expect(constantTimeEqual(a, a.subarray(0, 31))).toBe(false);
  });

  it('sha256Base64Url is the unpadded base64url SHA-256 (the attachment envelope `sha256`)', async () => {
    // SHA-256("abc"), RFC 6234.
    expect(await sha256Base64Url(new TextEncoder().encode('abc'))).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  });
});

describe('byte preservation on the wire layer', () => {
  it('openV2 returns the exact sealed bytes; the display decoder is a separate value', async () => {
    const bom = caseById.get('bom_zero_width')!;
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
      'deriveBits',
      'deriveKey',
    ])) as CryptoKeyPair;
    const spki = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
    const target = { id: deviceTargetId('d1'), publicKey: spki };
    const plaintext = base64ToBytes(bom.plaintextBase64);
    const sealed = await sealV2(plaintext, bom.matchId, [target], { contentKey: base64ToBytes(bom.contentKeyBase64) });
    expect(Buffer.from(sealed.contentKey).toString('base64')).toBe(bom.contentKeyBase64);

    const opened = await openV2(sealed.envelope, bom.matchId, [{ id: target.id, privateKey: pair.privateKey }]);
    expect(Buffer.from(opened.plaintext).toString('base64')).toBe(bom.plaintextBase64);
    expect(Buffer.from(opened.contentKey).toString('base64')).toBe(bom.contentKeyBase64);
    // The default TextDecoder (the display string) drops the BOM: re-encoding it would NOT verify.
    const display = await decryptV2(sealed.envelope, bom.matchId, [{ id: target.id, privateKey: pair.privateKey }]);
    expect(new TextEncoder().encode(display).length).toBe(bom.plaintextByteLength - 3);
  });

  it('a content key must be 32 bytes', async () => {
    await expect(
      sealV2(new Uint8Array([1]), 'm', [{ id: 'd:x', publicKey: 'AAAA' }], { contentKey: new Uint8Array(16) })
    ).rejects.toThrow(/32 bytes/);
  });
});

// ── The storage round trip through the app's real seal → open → store → reload → proof path ─────────

/** Every registered device, by user, as the mocked Chat registry serves it. */
const devices = new Map<string, { deviceId: string; publicKey: string }>();
const RECEIVER = 'receiver-user-0000';
let registering: string | null = null;

async function initDevice(userId: string): Promise<ChatEncryptionManager> {
  registering = userId;
  const manager = new ChatEncryptionManager(userId);
  await manager.initialize();
  registering = null;
  return manager;
}

beforeEach(() => {
  resetSharedEncryptionState();
  devices.clear();
  vi.clearAllMocks();
  api.registerDevice.mockImplementation(async (req: { deviceId: string; publicKey: string }) => {
    if (registering) devices.set(registering, { deviceId: req.deviceId, publicKey: req.publicKey });
    return {};
  });
  api.getHistoryState.mockResolvedValue({
    epochs: [{ epoch: 1, keyId: 'hk-1', publicKey: 'x', createdAt: 1 }],
    activeEpoch: 1,
    wraps: [],
  });
  api.putHistoryWrap.mockResolvedValue({});
  const registry = (userId: string) => {
    const d = devices.get(userId);
    return {
      userId,
      devices: d ? [{ ...d, platform: 'WEB', maxEnvelopeVersion: 2 }] : [],
    };
  };
  api.getSelfDevices.mockImplementation(async () => ({ devices: [] }));
  api.getPeerDevices.mockImplementation(async (userId: string) => registry(userId));
});

describe('storage round trip (every commitments case)', () => {
  it.each(vectors.commitments.map((c) => [c.id, c] as const))(
    '%s: seal → open → store → reload → proof gives back the fixture bytes and commitment',
    async (_id, c) => {
      const sender = await initDevice(c.senderId);
      await initDevice(RECEIVER);

      // 1. Seal on the sender's device with the case's content key (the app API takes the string the
      //    member typed; the vectors are valid UTF-8, so the bytes sealed must be the fixture's).
      const typed = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(base64ToBytes(c.plaintextBase64));
      const sealed = await sender.sealMessage(RECEIVER, c.matchId, typed, {
        contentKey: base64ToBytes(c.contentKeyBase64),
      });
      expect(sealed.commitment).toBe(c.commitmentBase64Url);
      expect(Buffer.from(sealed.franking.plaintext).toString('base64')).toBe(c.plaintextBase64);

      // What getMessages / onNewMessage returns for it.
      const server: ChatMessageExtended = {
        messageId: `msg-${c.id}`,
        matchId: c.matchId,
        senderId: c.senderId,
        ciphertext: sealed.ciphertext,
        commitment: sealed.commitment,
        timestamp: 1794678400000,
        status: 'SENT' as ChatMessageExtended['status'],
      };

      // 2. Open on the recipient's device through the chat's real path and keep it in its store.
      const receiver = new ChatEncryptionManager(RECEIVER);
      const opened = await openInboundMessage((ct) => receiver.openMessage(c.matchId, ct), server);
      expect(opened.undecryptable).toBe(false);
      const stored: ChatMessageView[] = [inboundMessageView(server, opened, RECEIVER)];
      expect(stored[0].verifiable).toBe(true);
      expect(stored[0].senderId).toBe(c.senderId);

      // 3. Reload: the web app keeps decrypted messages only in memory, so a reload is a fresh page
      //    (keys re-read from IndexedDB) opening the same server message again; the in-memory copy
      //    itself is also cloned, as any persistence would.
      resetSharedEncryptionState();
      const reloadedManager = new ChatEncryptionManager(RECEIVER);
      const reopened = await openInboundMessage((ct) => reloadedManager.openMessage(c.matchId, ct), server);
      const reloaded = [inboundMessageView(server, reopened, RECEIVER), structuredClone(stored[0])];

      for (const view of reloaded) {
        // 4. The proof CertifyMessages receives.
        const certifiable = certifiableMessage(view);
        expect(certifiable).not.toBeNull();
        const proof = messageProof(certifiable!);
        expect(proof).toEqual({
          messageId: `msg-${c.id}`,
          timestamp: 1794678400000,
          plaintext: c.plaintextBase64,
          frankingKey: c.frankingKeyBase64Url,
        });
        const bytes = base64ToBytes(proof.plaintext);
        expect(bytes.length).toBe(c.plaintextByteLength);
        expect(await computeCommitment(fromBase64Url(proof.frankingKey), c.matchId, c.senderId, bytes)).toBe(
          c.commitmentBase64Url
        );
      }
    }
  );

  it('a message whose commitment is for other bytes displays but is not verifiable', async () => {
    const c = caseById.get('crlf')!;
    const sender = await initDevice(c.senderId);
    await initDevice(RECEIVER);
    const sealed = await sender.sealMessage(RECEIVER, c.matchId, 'line one\r\nline two\r\n');
    const lf = caseById.get('whitespace')!;
    const server: ChatMessageExtended = {
      messageId: 'm-1',
      matchId: c.matchId,
      senderId: c.senderId,
      ciphertext: sealed.ciphertext,
      commitment: lf.commitmentBase64Url,
      timestamp: 1,
      status: 'SENT' as ChatMessageExtended['status'],
    };
    const receiver = new ChatEncryptionManager(RECEIVER);
    const opened = await openInboundMessage((ct) => receiver.openMessage(c.matchId, ct), server);
    const view = inboundMessageView(server, opened, RECEIVER);
    expect(view.ciphertext).toBe('line one\r\nline two\r\n');
    expect(view.verifiable).toBe(false);
    expect(view.franking).toBeUndefined();
    expect(certifiableMessage(view)).toBeNull();
  });

  it('the commitment is bound to the REAL sender id: the same message under another sender is not verifiable', async () => {
    const c = caseById.get('plain')!;
    const sender = await initDevice(c.senderId);
    await initDevice(RECEIVER);
    const sealed = await sender.sealMessage(RECEIVER, c.matchId, 'hello');
    const receiver = new ChatEncryptionManager(RECEIVER);
    const opened = await openInboundMessage((ct) => receiver.openMessage(c.matchId, ct), {
      matchId: c.matchId,
      senderId: 'someone-else',
      ciphertext: sealed.ciphertext,
      commitment: sealed.commitment,
    });
    expect(opened.text).toBe('hello');
    expect(opened.franking).toBeUndefined();
  });

  it('a message without a commitment (sent before franking) displays but is not verifiable', async () => {
    const c = caseById.get('plain')!;
    const sender = await initDevice(c.senderId);
    await initDevice(RECEIVER);
    const sealed = await sender.sealMessage(RECEIVER, c.matchId, 'hello');
    const receiver = new ChatEncryptionManager(RECEIVER);
    const opened = await openInboundMessage((ct) => receiver.openMessage(c.matchId, ct), {
      matchId: c.matchId,
      senderId: c.senderId,
      ciphertext: sealed.ciphertext,
      commitment: null,
    });
    expect(opened).toEqual({ text: 'hello', undecryptable: false });
  });

  it('the sender keeps its own exact bytes and franking key when it seals', async () => {
    const c = caseById.get('emoji_zwj')!;
    const sender = await initDevice(c.senderId);
    await initDevice(RECEIVER);
    const typed = Buffer.from(c.plaintextBase64, 'base64').toString('utf8');
    const sealed = await sender.sealMessage(RECEIVER, c.matchId, typed, { contentKey: base64ToBytes(c.contentKeyBase64) });
    expect(toBase64Url(sealed.franking.frankingKey)).toBe(c.frankingKeyBase64Url);
    expect(
      messageProof(
        certifiableMessage({ messageId: 'own', timestamp: 5, verifiable: true, franking: sealed.franking, status: 'SENT' })!
      ).plaintext
    ).toBe(c.plaintextBase64);
  });
});
