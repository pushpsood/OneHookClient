// @vitest-environment jsdom
/**
 * Chat refusals any call can meet (lib/chat-refusals.ts):
 *  - #20: an erased conversation answers AppSync getMessages / match subscriptions with errorType
 *    Unauthorized + `errorInfo.reason: CONVERSATION_ERASED`, and `GET /chat/registry/{userId}` with
 *    403 CONVERSATION_ERASED (403 CONVERSATION_ENDED while the other member's deletion is in stage 1).
 *    ERASED is handled exactly like a missed HOOK_ENDED (the chat is dropped, its badge cleared, the
 *    HOOK_ENDED effects run once); ENDED makes it read-only; each kept conversation is checked again
 *    when the AppSync connection comes back.
 *  - #25: DEVICE_REVOKED from any Chat REST route (not RegisterDevice) is reported app-wide.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  graphql: vi.fn(),
  subscribeError: null as null | ((err: unknown) => void),
  getState: vi.fn(),
  hubListeners: [] as Array<(capsule: unknown) => void>,
}));
vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: async () => ({ tokens: undefined }) }));
vi.mock('aws-amplify/api', () => ({
  CONNECTION_STATE_CHANGE: 'ConnectionStateChange',
  ConnectionState: {
    Connected: 'Connected',
    ConnectedPendingNetwork: 'ConnectedPendingNetwork',
    ConnectionDisrupted: 'ConnectionDisrupted',
    ConnectionDisruptedPendingNetwork: 'ConnectionDisruptedPendingNetwork',
    Connecting: 'Connecting',
    ConnectedPendingDisconnect: 'ConnectedPendingDisconnect',
    Disconnected: 'Disconnected',
    ConnectedPendingKeepAlive: 'ConnectedPendingKeepAlive',
  },
  generateClient: () => ({
    graphql: (args: { query: string }) => {
      if (/subscription/i.test(args.query)) {
        return {
          subscribe: (observer: { error: (err: unknown) => void }) => {
            mocks.subscribeError = observer.error;
            return { unsubscribe: () => undefined };
          },
        };
      }
      return mocks.graphql(args);
    },
  }),
}));
vi.mock('aws-amplify/utils', () => ({
  Hub: {
    listen: (_channel: string, cb: (capsule: unknown) => void) => {
      mocks.hubListeners.push(cb);
      return () => {
        mocks.hubListeners = mocks.hubListeners.filter((l) => l !== cb);
      };
    },
  },
}));

import { ChatApi, ChatMessagingApi } from '../api/chat';
import { sdkClient } from '../api/sdk-client';
import { GraphQLOperationError } from '../api/graphql-error';
import { ApiError } from '../lib/api-client';
import {
  conversationClosedReason,
  onChatDeviceRevoked,
  onConversationClosed,
  type ConversationClosedReason,
} from '../lib/chat-refusals';
import { useAppStore } from '../store/app-store';
import { useChatActivityStore, noteChatActivity } from '../store/archive-store';
import { StateApi } from '../api/state';
import { NotificationsApi } from '../api/notifications';
import { useAppNotifications } from '../hooks/use-app-notifications';
import { checkKeptConversations, useChatRefusals } from '../hooks/use-chat-refusals';
import * as chatEncryption from '../lib/chat-encryption';

const ERASED_GQL = {
  data: null,
  errors: [{ message: 'This conversation has ended', errorType: 'Unauthorized', errorInfo: { reason: 'CONVERSATION_ERASED' } }],
};
/** How Amplify reports a subscription AppSync refused at start (AWSWebSocketProvider). */
const ERASED_SUBSCRIPTION = {
  errors: [
    {
      message: `Connection failed: ${JSON.stringify({
        errors: [{ errorType: 'Unauthorized', message: 'This conversation has ended', errorInfo: { reason: 'CONVERSATION_ERASED' } }],
      })}`,
    },
  ],
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const closed: Array<[string, ConversationClosedReason]> = [];
let offClosed: () => void = () => undefined;

beforeEach(() => {
  closed.length = 0;
  offClosed = onConversationClosed((matchId, reason) => closed.push([matchId, reason]));
});

afterEach(() => {
  offClosed();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useAppStore.setState({ currentUser: null, userState: null, erasedMatchIds: new Set(), endedMatchIds: new Set() });
});

describe('conversationClosedReason', () => {
  it('reads every shape a closed conversation arrives in', () => {
    expect(
      conversationClosedReason(new GraphQLOperationError('x', 'Unauthorized', { reason: 'CONVERSATION_ERASED' }))
    ).toBe('ERASED');
    expect(conversationClosedReason(ERASED_GQL)).toBe('ERASED');
    expect(conversationClosedReason(ERASED_SUBSCRIPTION)).toBe('ERASED');
    expect(conversationClosedReason(new ApiError('x', 403, 'CONVERSATION_ERASED'))).toBe('ERASED');
    expect(conversationClosedReason(new ApiError('x', 403, 'CONVERSATION_ENDED'))).toBe('ENDED');
    expect(conversationClosedReason(Object.assign(new Error('UnknownError'), { code: 'CONVERSATION_ENDED' }))).toBe('ENDED');
  });

  it('is null for anything else, including a plain Unauthorized', () => {
    expect(conversationClosedReason(new GraphQLOperationError('x', 'Unauthorized'))).toBeNull();
    expect(conversationClosedReason(new ApiError('x', 403, 'FORBIDDEN'))).toBeNull();
    expect(conversationClosedReason({ errors: [{ message: 'Connection failed: {"errors":[{"errorType":"Unauthorized"}]}' }] })).toBeNull();
    expect(conversationClosedReason(undefined)).toBeNull();
  });
});

describe('api/chat reports a closed conversation', () => {
  it('getMessages: Unauthorized + CONVERSATION_ERASED', async () => {
    mocks.graphql.mockRejectedValue(ERASED_GQL);
    await expect(ChatMessagingApi.getMessages('m-1')).rejects.toBeInstanceOf(GraphQLOperationError);
    expect(closed).toEqual([['m-1', 'ERASED']]);
  });

  it('a match subscription refused with CONVERSATION_ERASED', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    ChatMessagingApi.subscribeToNewMessages('m-2', () => undefined);
    mocks.subscribeError!(ERASED_SUBSCRIPTION);
    expect(closed).toEqual([['m-2', 'ERASED']]);
  });

  it.each([
    ['CONVERSATION_ERASED', 'ERASED'],
    ['CONVERSATION_ENDED', 'ENDED'],
  ])('GET /chat/registry/{userId}: 403 %s', async (code, reason) => {
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { error: 'This conversation has ended', code })));
    await expect(ChatApi.getPeerDevices('peer-1', 'm-3')).rejects.toBeInstanceOf(ApiError);
    expect(closed).toEqual([['m-3', reason]]);
  });

  it('other failures report nothing', async () => {
    mocks.graphql.mockRejectedValue({ data: null, errors: [{ message: 'nope', errorType: 'Unauthorized' }] });
    await expect(ChatMessagingApi.getMessages('m-4')).rejects.toBeTruthy();
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { error: 'Forbidden', code: 'FORBIDDEN' })));
    await expect(ChatApi.getPeerDevices('peer-1', 'm-4')).rejects.toBeTruthy();
    expect(closed).toEqual([]);
  });
});

describe('DEVICE_REVOKED from any Chat REST route', () => {
  it('is reported for Chat routes but RegisterDevice, and never for other services', async () => {
    const reported = vi.fn();
    const off = onChatDeviceRevoked(reported);
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { error: 'This device was removed from the account', code: 'DEVICE_REVOKED' })));
    try {
      await expect(ChatApi.getHistoryState()).rejects.toBeTruthy();
      expect(reported).toHaveBeenCalledTimes(1);
      await expect(sdkClient.getChatSettings({})).rejects.toBeTruthy();
      expect(reported).toHaveBeenCalledTimes(2);
      // RegisterDevice's own refusal is handled by the registering manager (with `signOut`).
      await expect(
        ChatApi.registerDevice({ deviceId: 'd', publicKey: 'k', platform: 'WEB', maxEnvelopeVersion: 2 })
      ).rejects.toBeTruthy();
      expect(reported).toHaveBeenCalledTimes(2);
      // Not a Chat route.
      await expect(sdkClient.getPreferences({ userId: 'me' })).rejects.toBeTruthy();
      expect(reported).toHaveBeenCalledTimes(2);
    } finally {
      off();
    }
  });

  it('useChatRefusals hands it to handleChatDeviceRevoked for the signed-in member', async () => {
    const handle = vi.spyOn(chatEncryption, 'handleChatDeviceRevoked').mockResolvedValue(undefined);
    function Probe() {
      useChatRefusals('me');
      return null;
    }
    render(<Probe />);
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { error: 'removed', code: 'DEVICE_REVOKED' })));
    await expect(ChatApi.getSelfDevices()).rejects.toBeTruthy();
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle.mock.calls[0][0]).toBe('me');
  });
});

const HOOK = (matchId: string, peerId: string) => ({ matchId, peerId, origin: 'MATCH', hookedAt: 1, suspended: false });
const snapshot = (hooks: ReturnType<typeof HOOK>[]) => ({ userId: 'me', hooks }) as never;

describe('applying it in the app (use-app-notifications, use-chat-refusals)', () => {
  function Shell() {
    useAppNotifications('me', () => undefined);
    useChatRefusals('me');
    return null;
  }

  beforeEach(() => {
    vi.spyOn(NotificationsApi, 'subscribe').mockReturnValue(() => undefined);
    mocks.getState.mockReset();
    vi.spyOn(StateApi, 'getUserState').mockImplementation(mocks.getState);
  });

  it('ERASED: dropped like a missed HOOK_ENDED, once; a stale State read does not bring it back', async () => {
    useAppStore.setState({ currentUser: { id: 'me' } as never });
    useAppStore.getState().setUserState(snapshot([HOOK('m-1', 'p-1'), HOOK('m-2', 'p-2')]));
    noteChatActivity('m-1');
    // State still lists the erased hook (not caught up yet).
    mocks.getState.mockResolvedValue(snapshot([HOOK('m-1', 'p-1'), HOOK('m-2', 'p-2')]));
    const likes = vi.fn();
    window.addEventListener('onehook:likes-updated', likes);
    render(<Shell />);
    mocks.graphql.mockRejectedValue(ERASED_GQL);
    await act(async () => {
      await ChatMessagingApi.getMessages('m-1').catch(() => undefined);
      await ChatMessagingApi.getMessages('m-1').catch(() => undefined);
    });
    const hooks = () => useAppStore.getState().userState?.hooks.map((h) => h.matchId);
    expect(hooks()).toEqual(['m-2']);
    expect(useChatActivityStore.getState().unreadMatchIds.has('m-1')).toBe(false);
    // The HOOK_ENDED effects ran once: State re-read, likes re-read.
    expect(mocks.getState).toHaveBeenCalledTimes(1);
    expect(likes).toHaveBeenCalledTimes(1);
    await act(async () => undefined);
    expect(hooks()).toEqual(['m-2']);
    window.removeEventListener('onehook:likes-updated', likes);
  });

  it('ENDED: kept, marked read-only', async () => {
    useAppStore.getState().setUserState(snapshot([HOOK('m-1', 'p-1')]));
    render(<Shell />);
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { error: 'ended', code: 'CONVERSATION_ENDED' })));
    await act(async () => {
      await ChatApi.getPeerDevices('p-1', 'm-1').catch(() => undefined);
    });
    expect(useAppStore.getState().endedMatchIds.has('m-1')).toBe(true);
    expect(useAppStore.getState().userState?.hooks.map((h) => h.matchId)).toEqual(['m-1']);
  });

  it('on reconnect, every kept conversation is checked through the peer registry', async () => {
    useAppStore.getState().setUserState(snapshot([HOOK('m-1', 'p-1'), HOOK('m-2', 'p-2')]));
    mocks.getState.mockResolvedValue(snapshot([HOOK('m-1', 'p-1'), HOOK('m-2', 'p-2')]));
    render(<Shell />);
    const fetchMock = vi.fn(async (input: Request | string) => {
      const url = typeof input === 'string' ? input : input.url;
      return url.includes('/chat/registry/p-1')
        ? json(403, { error: 'ended', code: 'CONVERSATION_ERASED' })
        : json(200, { devices: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const emit = (connectionState: string) =>
      mocks.hubListeners.forEach((l) => l({ payload: { event: 'ConnectionStateChange', data: { connectionState } } }));
    emit('ConnectionDisrupted');
    await act(async () => {
      emit('Connected');
      await new Promise((r) => setTimeout(r, 20));
    });
    const urls = fetchMock.mock.calls.map(([input]) => (typeof input === 'string' ? input : (input as Request).url));
    expect(urls.some((u) => u.includes('/chat/registry/p-1') && u.includes('matchId=m-1'))).toBe(true);
    expect(urls.some((u) => u.includes('/chat/registry/p-2') && u.includes('matchId=m-2'))).toBe(true);
    expect(useAppStore.getState().userState?.hooks.map((h) => h.matchId)).toEqual(['m-2']);
  });

  it('checkKeptConversations never throws', async () => {
    useAppStore.getState().setUserState(snapshot([HOOK('m-1', 'p-1')]));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(checkKeptConversations()).resolves.toBeUndefined();
  });
});
