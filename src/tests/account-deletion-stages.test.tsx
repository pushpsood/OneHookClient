// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { notificationEffect, destinationForNotification } from '../lib/notification-effects';
import { conversationSuspensionReason, friendlyCallError } from '../lib/call-errors';
import { readOnlyCopy } from '../features/chat/hook-copy';
import { GraphQLOperationError } from '../api/graphql-error';

/**
 * What the web app does when another member's hook ends or they delete their account
 * (OneHookBackend AccountDeletionStages.java). Stage 1 sends HOOK_ENDED and makes the conversation
 * read-only with reason ENDED; the app drops it and re-reads everything that could still show them.
 */
const base = { id: 'hook-ended:m1:me', userId: 'me', title: 'A conversation has ended', body: "It's no longer available.", createdAt: 1, matchId: 'm1' };

describe('HOOK_ENDED', () => {
  it('re-reads hooks, archives, requests and likes, and says so neutrally', () => {
    const effect = notificationEffect({ ...base, kind: 'HOOK_ENDED' });
    expect(effect.refreshState).toBe(true);
    expect(effect.refreshArchives).toBe(true);
    expect(effect.refreshRequests).toBe(true);
    expect(effect.refreshLikes).toBe(true);
    expect(effect.toast).toEqual({ message: 'A conversation has ended', type: 'info' });
    expect(effect.toast?.message.toLowerCase()).not.toMatch(/delet|block|unhook/);
  });

  it('opens nothing: the conversation is gone', () => {
    expect(destinationForNotification({ ...base, kind: 'HOOK_ENDED' })).toEqual({ kind: 'none' });
  });

  it('falls back to its own copy without a title', () => {
    expect(notificationEffect({ ...base, kind: 'HOOK_ENDED', title: ' ' }).toast?.message).toBe('A conversation has ended.');
  });
});

describe('a conversation refused as ENDED', () => {
  const refused = new GraphQLOperationError('This conversation has ended', 'CONVERSATION_SUSPENDED', { reason: 'ENDED' });

  it('reads as ENDED, not paused', () => {
    expect(conversationSuspensionReason(refused)).toBe('ENDED');
  });

  it('explains itself in the chat and on a call', () => {
    expect(readOnlyCopy('ENDED')).toEqual({
      title: 'This conversation has ended',
      body: "It's no longer available.",
      composer: 'This conversation has ended',
    });
    expect(friendlyCallError(refused)).toBe('This conversation has ended, so calls are off.');
  });
});

const refreshState = vi.fn(async () => undefined);
const refreshArchivesMock = vi.fn(async () => undefined);
vi.mock('../hooks/use-api', () => ({ refreshUserStateInStore: () => refreshState() }));
vi.mock('../store/archive-store', () => ({ refreshArchives: () => refreshArchivesMock(), noteChatActivity: vi.fn() }));
vi.mock('../api/notifications', () => ({ NotificationsApi: { subscribe: () => () => undefined } }));

describe('coming back to the tab', () => {
  afterEach(() => {
    vi.useRealTimers();
    refreshState.mockClear();
    refreshArchivesMock.mockClear();
  });

  const setVisibility = (state: 'hidden' | 'visible') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('re-reads state, requests, archives and likes after 30 seconds away, not after a quick switch', async () => {
    vi.useFakeTimers();
    const { useAppNotifications, REFRESH_AFTER_HIDDEN_MS } = await import('../hooks/use-app-notifications');
    const likes = vi.fn();
    window.addEventListener('onehook:likes-updated', likes);
    renderHook(() => useAppNotifications('me', () => undefined));

    setVisibility('hidden');
    vi.advanceTimersByTime(5_000);
    setVisibility('visible');
    expect(refreshState).not.toHaveBeenCalled();

    setVisibility('hidden');
    vi.advanceTimersByTime(REFRESH_AFTER_HIDDEN_MS);
    setVisibility('visible');
    expect(refreshState).toHaveBeenCalledTimes(1);
    expect(refreshArchivesMock).toHaveBeenCalledTimes(1);
    expect(likes).toHaveBeenCalledTimes(1);
    window.removeEventListener('onehook:likes-updated', likes);
  });
});
