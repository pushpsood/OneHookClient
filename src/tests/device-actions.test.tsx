// @vitest-environment jsdom
/**
 * The four device actions (OneHookBackend docs/history-restore-plan.md 5.13): Sign out and Remove per
 * other device, Sign out of all other devices and Remove all other devices below the list; the SIGNED_OUT
 * notice and refusals on the device that was signed out.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ fetchAuthSession: vi.fn() }));
vi.mock('aws-amplify/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('aws-amplify/auth')>()),
  fetchAuthSession: mocks.fetchAuthSession,
}));

const enc = vi.hoisted(() => ({
  initialize: vi.fn(),
  getDeviceOverview: vi.fn(),
  revokeDevice: vi.fn(),
  passkeyRecords: vi.fn(),
  thisBrowserDeviceId: vi.fn(),
}));
vi.mock('../lib/chat-encryption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-encryption')>();
  class FakeManager {
    initialize = enc.initialize;
    getDeviceOverview = enc.getDeviceOverview;
    revokeDevice = enc.revokeDevice;
    passkeyRecords = enc.passkeyRecords;
  }
  return { ...actual, ChatEncryptionManager: FakeManager, thisBrowserDeviceId: enc.thisBrowserDeviceId };
});

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ToastProvider } from '../components/common/Toast';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';
import { ApiError } from '../lib/api-client';
import { GraphQLOperationError } from '../api/graphql-error';
import { DevicesApi } from '../api/devices';
import {
  DeviceManagementCard,
  REMOVE_OTHERS_COPY,
  SIGN_OUT_DEVICE_COPY,
  signOutDeviceErrorMessage,
} from '../components/profile/DeviceManagementCard';
import { onAccountChanged, onAccountRecoveryOpenRequested } from '../lib/account-events';
import { notificationEffect } from '../lib/notification-effects';
import { applyDeviceSignedOut } from '../lib/device-removed';
import { onSessionEndRequested, resetSessionEndedForTests, SESSION_ENDED_COPY } from '../lib/session-ended';
import {
  isDeviceRevoked,
  isSignedOutRefusal,
  onChatDeviceRevoked,
  onChatSignedOut,
  reportIfSessionEnded,
} from '../lib/chat-refusals';
import { DEVICE_REMOVED_MESSAGE } from '../lib/chat-encryption';

beforeAll(() => {
  if (typeof window.localStorage?.getItem !== 'function') {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      clear: () => void mem.clear(),
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      get length() {
        return mem.size;
      },
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  }
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  }
});

const fetchMock = vi.fn();
const ID_TOKEN = `e30.${btoa(JSON.stringify({ sub: 'u1' })).replace(/=+$/, '')}.sig`;

interface SentRequest {
  path: string;
  method: string;
  auth: string | null;
  userId: string | null;
  body: unknown;
}
/** What the SDK sent, in order (it calls `fetch(Request)`; the body is read before the answer resolves). */
const sent: SentRequest[] = [];

function answer(status: number, body: unknown) {
  fetchMock.mockImplementationOnce(async (input: Request) => {
    const text = await input.clone().text();
    sent.push({
      path: new URL(input.url).pathname,
      method: input.method,
      auth: input.headers.get('Authorization'),
      userId: input.headers.get('X-User-Id'),
      body: text ? JSON.parse(text) : undefined,
    });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

const OVERVIEW = {
  devices: [
    { deviceId: 'd1', platform: 'WEB', displayName: 'This browser', maxEnvelopeVersion: 2, isCurrentDevice: true },
    { deviceId: 'd2', platform: 'IOS', displayName: 'Old iPhone', maxEnvelopeVersion: 2, isCurrentDevice: false },
  ],
  historyStatus: 'not-yet',
  currentDeviceId: 'd1',
};

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  sent.length = 0;
  vi.stubGlobal('fetch', fetchMock);
  mocks.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => ID_TOKEN } } });
  useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1' } as unknown as UserProfile });
  enc.initialize.mockResolvedValue(undefined);
  enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: false });
  enc.getDeviceOverview.mockResolvedValue(OVERVIEW);
  resetSessionEndedForTests();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wrap = (node: ReactNode) => <ToastProvider>{node}</ToastProvider>;
const dialog = () => within(screen.getByRole('dialog'));
const lastRequest = (): SentRequest => sent.at(-1) as SentRequest;

describe('DevicesApi (through the SDK)', () => {
  it('Sign out POSTs /chat/devices/{id}/sign-out (SignOutDevice) with the SDK auth headers', async () => {
    answer(200, { deviceId: 'd2', signedOut: true });
    await DevicesApi.signOutDevice('d2');
    expect(lastRequest()).toEqual({
      path: '/chat/devices/d2/sign-out',
      method: 'POST',
      auth: `Bearer ${ID_TOKEN}`,
      userId: 'u1',
      body: undefined,
    });
  });

  it('Remove all other devices (RemoveOtherDevices) POSTs this device, whether it holds the key, and the acknowledgement', async () => {
    answer(200, { removed: 2, deviceIds: ['d2', 'd3'] });
    await expect(DevicesApi.removeOtherDevices({ deviceId: 'd1', holdsHistoryKey: true })).resolves.toEqual({
      removed: 2,
      deviceIds: ['d2', 'd3'],
    });
    expect(lastRequest().body).toEqual({ deviceId: 'd1', holdsHistoryKey: true });
    answer(200, { removed: 0, deviceIds: [] });
    await DevicesApi.removeOtherDevices({ deviceId: 'd1', holdsHistoryKey: false, acknowledgeHistoryLoss: true });
    expect(lastRequest()).toMatchObject({
      path: '/chat/devices/remove-others',
      body: { deviceId: 'd1', holdsHistoryKey: false, acknowledgeHistoryLoss: true },
    });
  });

  it('throws ApiError with status and code, and reports a SIGNED_OUT refusal app-wide', async () => {
    answer(409, { error: 'Your other devices are the only places your message history is kept.', code: 'ONLY_HISTORY_HOLDERS' });
    await expect(DevicesApi.removeOtherDevices({ deviceId: 'd1', holdsHistoryKey: false })).rejects.toMatchObject({
      status: 409,
      code: 'ONLY_HISTORY_HOLDERS',
    });
    const signedOut = vi.fn();
    const off = onChatSignedOut(signedOut);
    answer(401, { error: 'You were signed out from another device.', code: 'SIGNED_OUT' });
    await expect(DevicesApi.signOutDevice('d2')).rejects.toBeInstanceOf(ApiError);
    expect(signedOut).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('Sign out (one device)', () => {
  it('only other devices get Sign out and Remove', async () => {
    render(wrap(<DeviceManagementCard />));
    const buttons = await screen.findAllByRole('button', { name: SIGN_OUT_DEVICE_COPY.button });
    expect(buttons).toHaveLength(1);
    expect(uiInteractionFromTarget(buttons[0])).toEqual({ elementId: 'settings.device_sign_out', action: 'tap' });
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(1);
  });

  it('says what will happen, signs that device out, and says it is signed out', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: SIGN_OUT_DEVICE_COPY.button }));
    expect(screen.getByRole('heading', { name: 'Sign out Old iPhone?' })).toBeTruthy();
    expect(
      dialog().getByText(
        'It stops using your account now. Its message keys stay on it, so if you sign in there again your messages come back right away. Use Remove if you no longer trust this device.'
      )
    ).toBeTruthy();
    const confirm = dialog().getByRole('button', { name: 'Sign out' });
    expect(uiInteractionFromTarget(confirm)).toEqual({ elementId: 'settings.device_sign_out_confirm', action: 'submit' });
    expect(uiInteractionFromTarget(dialog().getByRole('button', { name: 'Cancel' }))).toEqual({
      elementId: 'settings.device_sign_out_confirm',
      action: 'dismiss',
    });
    answer(200, { deviceId: 'd2', signedOut: true });
    await act(async () => fireEvent.click(confirm));
    expect(lastRequest().path).toBe('/chat/devices/d2/sign-out');
    expect(await screen.findByText('Old iPhone is signed out.')).toBeTruthy();
    // Sign out never removes the device.
    expect(enc.revokeDevice).not.toHaveBeenCalled();
  });

  it('Cancel signs nothing out', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: SIGN_OUT_DEVICE_COPY.button }));
    fireEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('explains OWN_DEVICE and a device that is already gone', () => {
    expect(signOutDeviceErrorMessage(new ApiError('x', 409, 'OWN_DEVICE'))).toBe(SIGN_OUT_DEVICE_COPY.ownDevice);
    expect(signOutDeviceErrorMessage(new ApiError('Device not found', 404, 'NOT_FOUND'))).toBe(SIGN_OUT_DEVICE_COPY.gone);
    expect(signOutDeviceErrorMessage(new ApiError('Slow down.', 429, 'THROTTLED'))).toBe('Slow down.');
  });
});

describe('Remove all other devices', () => {
  const openConfirm = async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: REMOVE_OTHERS_COPY.button }));
  };

  it('is offered only when there is another device', async () => {
    enc.getDeviceOverview.mockResolvedValue({ ...OVERVIEW, devices: [OVERVIEW.devices[0]] });
    render(wrap(<DeviceManagementCard />));
    await screen.findByText('This browser');
    expect(screen.queryByRole('button', { name: REMOVE_OTHERS_COPY.button })).toBeNull();
    // Sign out of all other devices stays: other sessions may have no device entry.
    expect(screen.getByRole('button', { name: 'Sign out of all other devices' })).toBeTruthy();
  });

  it('says what will happen, then removes them and says how many', async () => {
    await openConfirm();
    expect(screen.getByRole('heading', { name: 'Remove all other devices?' })).toBeTruthy();
    expect(
      dialog().getByText(
        'They are signed out and their message keys are deleted. To use one again, sign in and restore your messages with your passkey or a QR code.'
      )
    ).toBeTruthy();
    const confirm = dialog().getByRole('button', { name: 'Remove' });
    expect(uiInteractionFromTarget(confirm)).toEqual({ elementId: 'settings.remove_others_confirm', action: 'submit' });
    const changes: string[] = [];
    const off = onAccountChanged((c) => changes.push(c));
    answer(200, { removed: 1, deviceIds: ['d2'] });
    await act(async () => fireEvent.click(confirm));
    expect(lastRequest()).toMatchObject({ path: '/chat/devices/remove-others', body: { deviceId: 'd1', holdsHistoryKey: false } });
    expect(await screen.findByText('Removed 1 other device.')).toBeTruthy();
    expect(changes).toContain('devices');
    off();
  });

  it('ONLY_HISTORY_HOLDERS: warns, and Remove anyway retries with the acknowledgement', async () => {
    await openConfirm();
    answer(409, { error: 'Your other devices are the only places your message history is kept.', code: 'ONLY_HISTORY_HOLDERS' });
    await act(async () => fireEvent.click(dialog().getByRole('button', { name: 'Remove' })));
    expect(await screen.findByRole('heading', { name: 'Your message history' })).toBeTruthy();
    expect(
      dialog().getByText(
        'Your other devices are the only places your message history is kept. Set up account recovery first, or remove them anyway and lose your old messages.'
      )
    ).toBeTruthy();
    const buttons = dialog()
      .getAllByRole('button')
      .map((b) => ({ name: b.textContent?.trim(), ...uiInteractionFromTarget(b) }));
    expect(buttons).toEqual([
      { name: 'Cancel', elementId: 'settings.remove_others_warning', action: 'dismiss' },
      { name: 'Set up recovery', elementId: 'settings.remove_others_warning', action: 'submit', value: 'setup_recovery' },
      { name: 'Remove anyway', elementId: 'settings.remove_others_warning', action: 'submit', value: 'remove_anyway' },
    ]);
    answer(200, { removed: 2, deviceIds: ['d2', 'd3'] });
    await act(async () => fireEvent.click(dialog().getByRole('button', { name: 'Remove anyway' })));
    expect(lastRequest().body).toEqual({ deviceId: 'd1', holdsHistoryKey: false, acknowledgeHistoryLoss: true });
    expect(await screen.findByText('Removed 2 other devices.')).toBeTruthy();
  });

  it('ONLY_HISTORY_HOLDERS: Set up recovery opens account recovery and removes nothing; Cancel removes nothing', async () => {
    const opened = vi.fn();
    const off = onAccountRecoveryOpenRequested(opened);
    await openConfirm();
    answer(409, { error: 'x', code: 'ONLY_HISTORY_HOLDERS' });
    await act(async () => fireEvent.click(dialog().getByRole('button', { name: 'Remove' })));
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Set up recovery' })));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('heading', { name: 'Your message history' })).toBeNull();
    off();

    fireEvent.click(screen.getByRole('button', { name: REMOVE_OTHERS_COPY.button }));
    answer(409, { error: 'x', code: 'ONLY_HISTORY_HOLDERS' });
    await act(async () => fireEvent.click(dialog().getByRole('button', { name: 'Remove' })));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says this browser holds the history key when it does (the server then never warns)', async () => {
    enc.getDeviceOverview.mockResolvedValue({ ...OVERVIEW, historyStatus: 'holding' });
    await openConfirm();
    answer(200, { removed: 1, deviceIds: ['d2'] });
    await act(async () => fireEvent.click(dialog().getByRole('button', { name: 'Remove' })));
    expect(lastRequest().body).toEqual({ deviceId: 'd1', holdsHistoryKey: true });
  });
});

describe('the device that was signed out (SIGNED_OUT)', () => {
  it('the notice maps to a signed-out device, with no toast', () => {
    const effect = notificationEffect({
      id: 'signed-out:d1:5',
      userId: 'u1',
      kind: 'SIGNED_OUT',
      title: 'Signed out',
      body: 'You were signed out from another device.',
      deviceId: 'd1',
      createdAt: 1,
    });
    expect(effect.deviceSignedOut).toEqual({ deviceId: 'd1' });
    expect(effect.toast).toBeUndefined();
    expect(effect.deviceRemoved).toBeUndefined();
  });

  it('naming this browser: ends the session as "signed-out" (keeps the device key); another device: re-reads the list', async () => {
    enc.thisBrowserDeviceId.mockResolvedValue('d1');
    const reasons: string[] = [];
    const off = onSessionEndRequested((r) => reasons.push(r));
    const changes: string[] = [];
    const offChanges = onAccountChanged((c) => changes.push(c));
    await expect(applyDeviceSignedOut('u1', 'd1')).resolves.toBe('this-device');
    expect(reasons).toEqual(['signed-out']);
    await expect(applyDeviceSignedOut('u1', 'd2')).resolves.toBe('other-device');
    expect(reasons).toEqual(['signed-out']);
    expect(changes).toEqual(['devices']);
    off();
    offChanges();
  });

  it('the sign-in screen says why, and a removed device says its keys were deleted', () => {
    expect(SESSION_ENDED_COPY['signed-out']).toBe(
      'You were signed out from another device. Your messages are still on this device; sign in to continue.'
    );
    expect(DEVICE_REMOVED_MESSAGE).toBe(
      'This device was removed from your account and its message keys were deleted. Sign in again and restore your messages with your passkey or a QR code.'
    );
  });

  it('recognises REST 401 SIGNED_OUT and AppSync errorInfo.reason SIGNED_OUT / DEVICE_REVOKED (a removal wins)', () => {
    const rest = new ApiError('You were signed out from another device.', 401, 'SIGNED_OUT');
    expect(isSignedOutRefusal(rest)).toBe(true);
    expect(isDeviceRevoked(rest)).toBe(false);
    const appsyncSignedOut = new GraphQLOperationError('You were signed out from another device', 'Unauthorized', { reason: 'SIGNED_OUT' });
    expect(isSignedOutRefusal(appsyncSignedOut)).toBe(true);
    const appsyncRemoved = new GraphQLOperationError('This device was removed from your account', 'Unauthorized', { reason: 'DEVICE_REVOKED' });
    expect(isDeviceRevoked(appsyncRemoved)).toBe(true);
    expect(isSignedOutRefusal(appsyncRemoved)).toBe(false);
    // A subscription that failed to start: Amplify's "Connection failed: <payload>" text.
    const subscription = {
      errors: [{ message: 'Connection failed: {"errors":[{"errorType":"Unauthorized","errorInfo":{"reason":"SIGNED_OUT"}}]}' }],
    };
    expect(isSignedOutRefusal(subscription)).toBe(true);
    // An ordinary Unauthorized (a conversation that is over) is neither.
    const other = new GraphQLOperationError('nope', 'Unauthorized', { reason: 'CONVERSATION_ERASED' });
    expect(isSignedOutRefusal(other)).toBe(false);
    expect(isDeviceRevoked(other)).toBe(false);
  });

  it('reports an ended AppSync sign-in app-wide', () => {
    const signedOut = vi.fn();
    const removed = vi.fn();
    const off1 = onChatSignedOut(signedOut);
    const off2 = onChatDeviceRevoked(removed);
    expect(reportIfSessionEnded(new GraphQLOperationError('x', 'Unauthorized', { reason: 'SIGNED_OUT' }))).toBe(true);
    expect(reportIfSessionEnded(new GraphQLOperationError('x', 'Unauthorized', { reason: 'DEVICE_REVOKED' }))).toBe(true);
    expect(reportIfSessionEnded(new GraphQLOperationError('x', 'Unauthorized'))).toBe(false);
    expect(signedOut).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(1);
    off1();
    off2();
  });
});
