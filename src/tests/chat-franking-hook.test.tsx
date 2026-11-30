// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

/**
 * Message franking in the real chat hook (`useChatMessages`), with the real E2EE managers (keys in
 * fake-indexeddb) and only the network faked:
 *
 *  - send: `sendMessage` carries the commitment computed from the message's content key over the exact
 *    sealed bytes, and the sender keeps them (`verifiable`, `franking`);
 *  - attachments: the envelope carries `sha256` of the plaintext file bytes, and the message is franked;
 *  - receive: a message whose commitment verifies against its real sender is `verifiable` and keeps its
 *    exact bytes (a BOM included); a missing or wrong commitment displays the same, unverifiable;
 *  - reload: `refetch` opens the messages again and yields the same bytes;
 *  - the report evidence window loader keeps the same franking material.
 */

const api = vi.hoisted(() => ({
  chat: {
    registerDevice: vi.fn(),
    getSelfDevices: vi.fn(),
    getPeerDevices: vi.fn(),
    getHistoryState: vi.fn(),
    putHistoryWrap: vi.fn(),
    establishHistoryEpoch: vi.fn(),
    getMediaUploadUrl: vi.fn(),
    certifyMessages: vi.fn(),
  },
  messaging: {
    getMessages: vi.fn(),
    getStarredMessages: vi.fn(),
    sendMessage: vi.fn(),
    subscribeToNewMessages: vi.fn(() => () => undefined),
    subscribeToStatusUpdates: vi.fn(() => () => undefined),
    subscribeToDeletions: vi.fn(() => () => undefined),
    subscribeToReactions: vi.fn(() => () => undefined),
    subscribeToTyping: vi.fn(() => () => undefined),
    subscribeToPresence: vi.fn(() => () => undefined),
    subscribeToScreenshots: vi.fn(() => () => undefined),
    updatePresence: vi.fn(async () => undefined),
  },
  putCiphertext: vi.fn(async () => undefined),
}));

vi.mock('../api/chat', () => ({ ChatApi: api.chat, ChatMessagingApi: api.messaging }));
vi.mock('../api/rest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/rest')>()),
  ChatSettingsApi: { get: async () => ({}) },
}));
vi.mock('../lib/attachment-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/attachment-transport')>()),
  putCiphertext: api.putCiphertext,
}));

import { useChatMessages } from '../hooks/use-api';
import { useAppStore } from '../store/app-store';
import { ChatEncryptionManager, resetSharedEncryptionState } from '../lib/chat-encryption';
import { decodeMessagePlaintext } from '../lib/chat-attachments';
import { computeCommitment, sha256Base64Url, verifyCommitment } from '../lib/message-franking';
import { certifiableMessage, messageProof } from '../lib/message-certify';
import { base64ToBytes, loadFrankingVectors } from './support/franking';

const MATCH = 'f25c0d0e-0cc3-4eed-9b1b-1a2f0df65677';
const ME = 'me-user-1';
const PEER = 'peer-user-2';
const devices = new Map<string, { deviceId: string; publicKey: string }>();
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
  api.chat.registerDevice.mockImplementation(async (req: { deviceId: string; publicKey: string }) => {
    if (registering) devices.set(registering, { deviceId: req.deviceId, publicKey: req.publicKey });
    return {};
  });
  api.chat.getHistoryState.mockResolvedValue({ epochs: [{ epoch: 1, keyId: 'hk-1', publicKey: 'x', createdAt: 1 }], activeEpoch: 1, wraps: [] });
  api.chat.putHistoryWrap.mockResolvedValue({});
  api.chat.getSelfDevices.mockResolvedValue({ devices: [] });
  api.chat.getPeerDevices.mockImplementation(async (userId: string) => {
    const d = devices.get(userId);
    return { userId, devices: d ? [{ ...d, platform: 'WEB', maxEnvelopeVersion: 2 }] : [] };
  });
  api.messaging.getStarredMessages.mockResolvedValue([]);
  useAppStore.setState({ currentUser: { id: ME } as never });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function renderChat() {
  const hook = renderHook(() => useChatMessages(MATCH, PEER));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe('useChatMessages: send', () => {
  it('sendMessage carries the commitment; the sender keeps its exact bytes and franking key', async () => {
    await initDevice(PEER);
    await initDevice(ME);
    api.messaging.getMessages.mockResolvedValue([]);
    api.messaging.sendMessage.mockImplementation(async (matchId: string, senderId: string, ciphertext: string, commitment: string) => ({
      messageId: 'srv-1', matchId, senderId, ciphertext, commitment, timestamp: 1794678400000, status: 'SENT',
    }));
    const { result } = await renderChat();

    const text = '\uFEFFcafe\u0301  \r\n';
    await act(async () => {
      await result.current.sendMessage(text);
    });

    expect(api.messaging.sendMessage).toHaveBeenCalledTimes(1);
    const [matchId, senderId, ciphertext, commitment] = api.messaging.sendMessage.mock.calls[0];
    expect([matchId, senderId]).toEqual([MATCH, ME]);
    expect(commitment).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const sent = result.current.messages.find((m) => m.messageId === 'srv-1')!;
    expect(sent.verifiable).toBe(true);
    expect(Array.from(sent.franking!.plaintext)).toEqual(Array.from(new TextEncoder().encode(text)));
    expect(Array.from(sent.franking!.plaintext.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    // The commitment is over those bytes, this user as the sender, this match.
    expect(await computeCommitment(sent.franking!.frankingKey, MATCH, ME, sent.franking!.plaintext)).toBe(commitment);

    // And the peer verifies it from the ciphertext alone.
    const peer = new ChatEncryptionManager(PEER);
    const opened = await peer.openMessage(MATCH, ciphertext);
    expect(await verifyCommitment({ contentKey: opened.contentKey, matchId: MATCH, senderId: ME, plaintext: opened.plaintext, commitment })).not.toBeNull();
  });

  it('an attachment envelope carries sha256 of the plaintext file bytes, and the message is franked', async () => {
    await initDevice(PEER);
    await initDevice(ME);
    api.messaging.getMessages.mockResolvedValue([]);
    api.chat.getMediaUploadUrl.mockResolvedValue({ objectKey: `${MATCH}/obj-1`, uploadUrl: 'https://s3/upload' });
    api.messaging.sendMessage.mockImplementation(async (matchId: string, senderId: string, ciphertext: string, commitment: string) => ({
      messageId: 'srv-2', matchId, senderId, ciphertext, commitment, timestamp: 1794678400001, status: 'SENT',
    }));
    const { result } = await renderChat();
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 250]);
    // jsdom's Blob has no arrayBuffer(), and the bubble's object URL is not under test.
    const blob = new Blob([bytes], { type: 'application/pdf' });
    Object.defineProperty(blob, 'arrayBuffer', { value: async () => bytes.slice().buffer });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local');
    await act(async () => {
      await result.current.sendAttachment({
        blob,
        kind: 'file',
        mime: 'application/pdf',
        name: 'plan.pdf',
        size: bytes.length,
      });
    });
    const [, , ciphertext, commitment] = api.messaging.sendMessage.mock.calls[0];
    expect(commitment).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const peer = new ChatEncryptionManager(PEER);
    const opened = await peer.openMessage(MATCH, ciphertext);
    const decoded = decodeMessagePlaintext(new TextDecoder().decode(opened.plaintext));
    expect(decoded.type).toBe('attachment');
    if (decoded.type === 'attachment') expect(decoded.envelope.sha256).toBe(await sha256Base64Url(bytes));
    const sent = result.current.messages.find((m) => m.messageId === 'srv-2')!;
    expect(sent.verifiable).toBe(true);
    expect(await computeCommitment(sent.franking!.frankingKey, MATCH, ME, sent.franking!.plaintext)).toBe(commitment);
  });
});

describe('useChatMessages: receive, verify, reload', () => {
  it('keeps the exact bytes of a verified message; a missing or wrong commitment displays the same, unverifiable', async () => {
    const vectors = loadFrankingVectors();
    const bom = vectors.commitments.find((c) => c.id === 'bom_zero_width')!;
    const peer = await initDevice(PEER);
    await initDevice(ME);
    const typed = new TextDecoder('utf-8', { ignoreBOM: true }).decode(base64ToBytes(bom.plaintextBase64));
    const a = await peer.sealMessage(ME, MATCH, typed);
    const b = await peer.sealMessage(ME, MATCH, 'no commitment');
    const c = await peer.sealMessage(ME, MATCH, 'wrong commitment');
    const server = [
      { messageId: 'a', matchId: MATCH, senderId: PEER, ciphertext: a.ciphertext, commitment: a.commitment, timestamp: 1, status: 'READ' },
      { messageId: 'b', matchId: MATCH, senderId: PEER, ciphertext: b.ciphertext, commitment: null, timestamp: 2, status: 'READ' },
      { messageId: 'c', matchId: MATCH, senderId: PEER, ciphertext: c.ciphertext, commitment: a.commitment, timestamp: 3, status: 'READ' },
    ];
    api.messaging.getMessages.mockResolvedValue(server);
    const { result } = await renderChat();
    await waitFor(() => expect(result.current.messages).toHaveLength(3));

    const [ma, mb, mc] = result.current.messages;
    // Display unchanged: the default decoder (BOM dropped from the shown text).
    expect(ma.ciphertext).toBe(typed.replace(/^\uFEFF/, ''));
    expect(ma.verifiable).toBe(true);
    expect(Buffer.from(ma.franking!.plaintext).toString('base64')).toBe(bom.plaintextBase64);
    expect([mb.ciphertext, mb.verifiable, mb.franking]).toEqual(['no commitment', false, undefined]);
    expect([mc.ciphertext, mc.verifiable, mc.franking]).toEqual(['wrong commitment', false, undefined]);

    // Reload (the web keeps messages in memory only: a reload opens them again).
    const before = messageProof(certifiableMessage(ma)!);
    await act(async () => {
      await result.current.refetch();
    });
    const reloaded = result.current.messages.find((m) => m.messageId === 'a')!;
    expect(messageProof(certifiableMessage(reloaded)!)).toEqual(before);
    expect(before.plaintext).toBe(bom.plaintextBase64);

    // The report evidence window loader opens them the same way.
    api.messaging.getMessages.mockResolvedValueOnce(server).mockResolvedValue([]);
    let window: Awaited<ReturnType<typeof result.current.loadEvidenceWindow>> = [];
    await act(async () => {
      window = await result.current.loadEvidenceWindow();
    });
    const evidenceA = window.find((m) => m.messageId === 'a')!;
    expect(Buffer.from(evidenceA.franking!.plaintext).toString('base64')).toBe(bom.plaintextBase64);
    expect(window.find((m) => m.messageId === 'b')!.franking).toBeUndefined();
  });
});
