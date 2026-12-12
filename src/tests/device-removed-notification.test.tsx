// @vitest-environment jsdom
/**
 * A live DEVICE_REMOVED notification (lib/notification-effects.ts, lib/device-removed.ts,
 * hooks/use-app-notifications.ts, api/notifications.ts): when it names THIS browser's chat device, the
 * DEVICE_REVOKED path runs (keys deleted, the app told once, AppContent signs out under the
 * session-ended lock); for another device the device list is re-read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const enc = vi.hoisted(() => ({ thisDeviceId: null as string | null }));
vi.mock('../lib/chat-encryption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-encryption')>();
  return { ...actual, thisBrowserDeviceId: vi.fn(async () => enc.thisDeviceId) };
});

const notifications = vi.hoisted(() => ({ emit: null as null | ((n: unknown) => void) }));
vi.mock('../api/notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/notifications')>();
  return {
    ...actual,
    NotificationsApi: {
      subscribe: (_userId: string, cb: (n: unknown) => void) => {
        notifications.emit = cb;
        return () => {
          notifications.emit = null;
        };
      },
    },
  };
});
const appsync = vi.hoisted(() => ({
  queries: [] as string[],
  handlers: [] as { next: (v: unknown) => void; error: (e: unknown) => void }[],
}));
vi.mock('../api/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/chat')>();
  return {
    ...actual,
    appSyncClient: () => ({
      graphql: ({ query }: { query: string }) => {
        appsync.queries.push(query);
        return {
          subscribe: (h: { next: (v: unknown) => void; error: (e: unknown) => void }) => {
            appsync.handlers.push(h);
            return { unsubscribe: () => undefined };
          },
        };
      },
    }),
  };
});
vi.mock('../hooks/use-api', () => ({ refreshUserStateInStore: vi.fn(async () => undefined) }));
vi.mock('../store/archive-store', () => ({ refreshArchives: vi.fn(async () => undefined), noteChatActivity: vi.fn() }));

import { notificationEffect } from '../lib/notification-effects';
import { applyDeviceRemoved } from '../lib/device-removed';
import { onDeviceRevoked, resetSharedEncryptionState } from '../lib/chat-encryption';
import { onAccountChanged } from '../lib/account-events';
import { useAppNotifications } from '../hooks/use-app-notifications';
import { isMissingDeviceIdFieldError } from '../api/notifications';
import { claimSessionEnd, releaseSessionEnd, resetSessionEndedForTests } from '../lib/session-ended';

const USER = 'sub-me';
const removed = (deviceId: unknown, id = 'n-1') => ({
  id,
  userId: USER,
  kind: 'DEVICE_REMOVED',
  title: 'Device removed',
  body: '',
  deviceId,
  createdAt: 1,
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });

let revoked: string[];
let changes: string[];
let offRevoked: () => void;
let offChanges: () => void;

beforeEach(() => {
  resetSharedEncryptionState();
  resetSessionEndedForTests();
  enc.thisDeviceId = 'dev-this';
  revoked = [];
  changes = [];
  offRevoked = onDeviceRevoked((userId) => revoked.push(userId));
  offChanges = onAccountChanged((c) => changes.push(c));
});

afterEach(() => {
  offRevoked();
  offChanges();
});

describe('notificationEffect(DEVICE_REMOVED)', () => {
  it('carries the device id, read defensively; no toast, no other refresh', () => {
    expect(notificationEffect(removed('dev-1') as never)).toEqual({
      refreshState: false,
      refreshRequests: false,
      refreshProfile: false,
      deviceRemoved: { deviceId: 'dev-1' },
    });
    expect(notificationEffect(removed(null) as never).deviceRemoved).toEqual({ deviceId: null });
    expect(notificationEffect(removed(42) as never).deviceRemoved).toEqual({ deviceId: null });
    const { deviceId: _omit, ...withoutField } = removed('x');
    expect(notificationEffect(withoutField as never).deviceRemoved).toEqual({ deviceId: null });
  });
});

describe('applyDeviceRemoved', () => {
  it('this browser\u2019s device id: the DEVICE_REVOKED path (the app is told once), no list refresh', async () => {
    await expect(applyDeviceRemoved(USER, 'dev-this')).resolves.toBe('this-device');
    expect(revoked).toEqual([USER]);
    expect(changes).toEqual([]);
    // A second one on this page does not report it again.
    await applyDeviceRemoved(USER, 'dev-this');
    expect(revoked).toEqual([USER]);
  });

  it('another device: re-reads the device list and keeps this browser signed in', async () => {
    await expect(applyDeviceRemoved(USER, 'dev-other')).resolves.toBe('other-device');
    expect(revoked).toEqual([]);
    expect(changes).toEqual(['devices']);
  });

  it('no device id, or this browser has none: only a list refresh', async () => {
    await expect(applyDeviceRemoved(USER, null)).resolves.toBe('other-device');
    enc.thisDeviceId = null;
    await expect(applyDeviceRemoved(USER, 'dev-this')).resolves.toBe('other-device');
    expect(revoked).toEqual([]);
    expect(changes).toEqual(['devices', 'devices']);
  });
});

describe('useAppNotifications', () => {
  it('a DEVICE_REMOVED for this browser runs the sign-out path once, even when delivered twice', async () => {
    renderHook(() => useAppNotifications(USER, () => undefined));
    await act(async () => notifications.emit?.(removed('dev-this', 'n-1')));
    await act(async () => notifications.emit?.(removed('dev-this', 'n-2')));
    await flush();
    expect(revoked).toEqual([USER]);
  });

  it('a DEVICE_REMOVED for another device refreshes the device list only', async () => {
    renderHook(() => useAppNotifications(USER, () => undefined));
    await act(async () => notifications.emit?.(removed('dev-other')));
    await flush();
    expect(revoked).toEqual([]);
    expect(changes).toEqual(['devices']);
  });

  it('the session-ended lock: an AppContent-style handler signs out once while another sign-out runs', async () => {
    // AppContent's onDeviceRevoked handler: `if (!claimSessionEnd()) return;` then signs out.
    const signOuts: string[] = [];
    const off = onDeviceRevoked(() => {
      if (!claimSessionEnd()) return;
      signOuts.push('device-removed');
    });
    expect(claimSessionEnd()).toBe(true); // e.g. use-session-ended already signing out
    renderHook(() => useAppNotifications(USER, () => undefined));
    await act(async () => notifications.emit?.(removed('dev-this')));
    await flush();
    expect(signOuts).toEqual([]);
    releaseSessionEnd();
    off();
  });
});

describe('the onNotification selection', () => {
  it('selects deviceId, and falls back to the old selection when the schema lacks it', async () => {
    appsync.queries = [];
    appsync.handlers = [];
    const actual = await vi.importActual<typeof import('../api/notifications')>('../api/notifications');
    const got: unknown[] = [];
    const unsubscribe = actual.NotificationsApi.subscribe(USER, (n) => got.push(n));
    expect(appsync.queries[0]).toMatch(/\bdeviceId\b/);
    appsync.handlers[0].error({
      errors: [{ message: "Validation error of type FieldUndefined: Field 'deviceId' in type 'Notification' is undefined" }],
    });
    expect(appsync.queries).toHaveLength(2);
    expect(appsync.queries[1]).not.toMatch(/deviceId/);
    expect(appsync.queries[1]).toMatch(/matchId\s+createdAt/);
    appsync.handlers[1].next({ data: { onNotification: { id: 'n', kind: 'MUTUAL_MATCH' } } });
    expect(got).toEqual([{ id: 'n', kind: 'MUTUAL_MATCH' }]);
    // Any other error does not resubscribe.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    appsync.handlers[1].error(new Error('Socket closed'));
    expect(appsync.queries).toHaveLength(2);
    unsubscribe();
  });

  it('recognises AppSync rejecting the new deviceId field (so it resubscribes without it)', () => {
    expect(
      isMissingDeviceIdFieldError({
        errors: [{ message: "Validation error of type FieldUndefined: Field 'deviceId' in type 'Notification' is undefined @ 'onNotification/deviceId'" }],
      })
    ).toBe(true);
    expect(isMissingDeviceIdFieldError(new Error('Connection failed: Socket closed'))).toBe(false);
    expect(isMissingDeviceIdFieldError(undefined)).toBe(false);
  });
});
