// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

/**
 * Receipts in the real chat hook (`useChatMessages`) and the app-wide watcher (`useDeliveryReceipts`),
 * with only the network faked:
 *  - a partner message from the read, or live from onNewMessage, is marked delivered at once;
 *  - the watcher marks a partner message delivered with no conversation open;
 *  - markAsRead sends only when the member's read receipts are on (and known);
 *  - an onMessageStatusUpdate event moves the sender's bubble in place, never backwards.
 */

type Handler = (value: unknown) => void;
const handlers = vi.hoisted(() => ({ newMessage: [] as Handler[], status: [] as Handler[] }));
const settings = vi.hoisted(() => ({ readReceipts: true }));
const api = vi.hoisted(() => ({
  chat: {
    registerDevice: vi.fn(async () => ({})),
    getSelfDevices: vi.fn(async () => ({ devices: [] })),
    getPeerDevices: vi.fn(async () => ({ devices: [] })),
    getHistoryState: vi.fn(async () => ({ epochs: [], wraps: [] })),
    putHistoryWrap: vi.fn(async () => ({})),
    establishHistoryEpoch: vi.fn(async () => ({})),
  },
  messaging: {
    getMessages: vi.fn(),
    getStarredMessages: vi.fn(async () => []),
    markAsDelivered: vi.fn(async () => ({})),
    markAsRead: vi.fn(async () => ({})),
    subscribeToNewMessages: vi.fn((_m: string, cb: Handler) => (handlers.newMessage.push(cb), () => undefined)),
    subscribeToStatusUpdates: vi.fn((_m: string, cb: Handler) => (handlers.status.push(cb), () => undefined)),
    subscribeToDeletions: vi.fn(() => () => undefined),
    subscribeToReactions: vi.fn(() => () => undefined),
    subscribeToTyping: vi.fn(() => () => undefined),
    subscribeToPresence: vi.fn(() => () => undefined),
    subscribeToScreenshots: vi.fn(() => () => undefined),
    updatePresence: vi.fn(async () => undefined),
    sendTypingIndicator: vi.fn(async () => undefined),
  },
}));

vi.mock('../api/chat', () => ({ ChatApi: api.chat, ChatMessagingApi: api.messaging }));
vi.mock('../api/rest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/rest')>()),
  ChatSettingsApi: { get: async () => ({ readReceipts: settings.readReceipts, typingIndicators: true }) },
}));

import { useChatMessages } from '../hooks/use-api';
import { useDeliveryReceipts } from '../hooks/use-delivery-receipts';
import { useAppStore } from '../store/app-store';

const MATCH = 'match-receipts-1';
const ME = 'me-user-1';
const PEER = 'peer-user-2';
let seq = 0;
const nextId = () => `msg-${++seq}-${Date.now()}`;
const message = (id: string, senderId: string, status = 'SENT') => ({
  messageId: id, matchId: MATCH, senderId, ciphertext: 'not-a-v2-envelope', timestamp: 1_794_678_400_000 + seq, status,
});

beforeEach(() => {
  vi.clearAllMocks();
  handlers.newMessage.length = 0;
  handlers.status.length = 0;
  settings.readReceipts = true;
  useAppStore.setState({ currentUser: { id: ME } as never });
});

afterEach(() => cleanup());

async function renderChat() {
  const hook = renderHook(() => useChatMessages(MATCH, PEER));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe('delivered receipts', () => {
  it('a partner message from the read is marked delivered at once (own messages are not)', async () => {
    const theirs = nextId();
    const mine = nextId();
    api.messaging.getMessages.mockResolvedValue([message(theirs, PEER), message(mine, ME)]);
    await renderChat();
    await waitFor(() => expect(api.messaging.markAsDelivered).toHaveBeenCalledWith(MATCH, expect.any(Number), theirs, ME));
    expect(api.messaging.markAsDelivered).not.toHaveBeenCalledWith(MATCH, expect.any(Number), mine, ME);
  });

  it('a partner message arriving live is marked delivered as soon as it is opened', async () => {
    api.messaging.getMessages.mockResolvedValue([]);
    const { result } = await renderChat();
    const id = nextId();
    await act(async () => {
      handlers.newMessage.at(-1)!(message(id, PEER));
    });
    await waitFor(() => expect(result.current.messages.some((m) => m.messageId === id)).toBe(true));
    expect(api.messaging.markAsDelivered).toHaveBeenCalledTimes(1);
    expect(api.messaging.markAsDelivered).toHaveBeenCalledWith(MATCH, expect.any(Number), id, ME);
  });

  it('the app-wide watcher delivers with no conversation open, once per message, never for own messages', () => {
    renderHook(() => useDeliveryReceipts(ME, ['match-a', 'match-b', 'match-a']));
    expect(api.messaging.subscribeToNewMessages).toHaveBeenCalledTimes(2);
    const id = nextId();
    handlers.newMessage[0]({ ...message(id, PEER), matchId: 'match-a' });
    handlers.newMessage[0]({ ...message(id, PEER), matchId: 'match-a' });
    handlers.newMessage[1]({ ...message(nextId(), ME), matchId: 'match-b' });
    expect(api.messaging.markAsDelivered).toHaveBeenCalledTimes(1);
    expect(api.messaging.markAsDelivered).toHaveBeenCalledWith('match-a', expect.any(Number), id, ME);
  });
});

describe('read receipts', () => {
  it('markAsRead sends at once when read receipts are on, and the partner message reads READ', async () => {
    const id = nextId();
    api.messaging.getMessages.mockResolvedValue([message(id, PEER, 'DELIVERED')]);
    const { result } = await renderChat();
    await waitFor(() => expect(result.current.readReceiptsEnabled).toBe(true));
    await act(async () => {
      await result.current.markAsRead(id);
    });
    expect(api.messaging.markAsRead).toHaveBeenCalledWith(MATCH, expect.any(Number), id, ME);
    expect(result.current.messages.find((m) => m.messageId === id)?.status).toBe('READ');
  });

  it('"Read receipts" off: nothing is sent (delivered still is)', async () => {
    settings.readReceipts = false;
    const id = nextId();
    api.messaging.getMessages.mockResolvedValue([message(id, PEER)]);
    const { result } = await renderChat();
    await waitFor(() => expect(api.messaging.markAsDelivered).toHaveBeenCalled());
    await act(async () => {
      await result.current.markAsRead(id);
    });
    expect(result.current.readReceiptsEnabled).toBe(false);
    expect(api.messaging.markAsRead).not.toHaveBeenCalled();
  });
});

describe('sender side', () => {
  it('an onMessageStatusUpdate event updates the bubble in place and never moves it back', async () => {
    const id = nextId();
    api.messaging.getMessages.mockResolvedValue([message(id, ME)]);
    const { result } = await renderChat();
    const status = () => result.current.messages.find((m) => m.messageId === id)?.status;
    expect(status()).toBe('SENT');
    act(() => handlers.status.at(-1)!({ matchId: MATCH, messageId: id, status: 'DELIVERED', timestamp: 1 }));
    expect(status()).toBe('DELIVERED');
    act(() => handlers.status.at(-1)!({ matchId: MATCH, messageId: id, status: 'READ', timestamp: 1 }));
    expect(status()).toBe('READ');
    act(() => handlers.status.at(-1)!({ matchId: MATCH, messageId: id, status: 'DELIVERED', timestamp: 1 }));
    expect(status()).toBe('READ');
  });
});

it('applies saved privacy and timer preferences to the open conversation', async () => {
  api.messaging.getMessages.mockResolvedValue([]);
  const { result } = await renderChat();
  await waitFor(() => expect(result.current.readReceiptsEnabled).toBe(true));
  act(() => result.current.applyChatSettings({
    readReceipts: false, typingIndicators: false, lastSeenVisibility: 'NOBODY', defaultDisappearingSeconds: 86400,
  } as import('../api/rest').ChatSettings));
  expect(result.current.readReceiptsEnabled).toBe(false);
  expect(result.current.defaultDisappearingSeconds).toBe(86400);
  result.current.sendTyping(true);
  expect(api.messaging.sendTypingIndicator).not.toHaveBeenCalled();
  expect(api.messaging.updatePresence).toHaveBeenCalledWith(MATCH, ME, 'OFFLINE');
});
