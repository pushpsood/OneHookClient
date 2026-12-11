// @vitest-environment jsdom
/**
 * Removing a device (OneHookBackend docs/history-restore-plan.md §5.13) and the sign-out option
 * "Also remove this device's message keys" (§5.11).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '../components/common/Toast';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';

const enc = vi.hoisted(() => ({
  initialize: vi.fn(),
  getDeviceOverview: vi.fn(),
  revokeDevice: vi.fn(),
  passkeyRecords: vi.fn(),
}));
vi.mock('../lib/chat-encryption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-encryption')>();
  class FakeManager {
    initialize = enc.initialize;
    getDeviceOverview = enc.getDeviceOverview;
    revokeDevice = enc.revokeDevice;
    passkeyRecords = enc.passkeyRecords;
  }
  return { ...actual, ChatEncryptionManager: FakeManager };
});

import { DeviceManagementCard, REMOVE_DEVICE_COPY } from '../components/profile/DeviceManagementCard';
import { LOGOUT_COPY, LogoutConfirmDialog } from '../app/LogoutConfirmDialog';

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

const auth = { logout: vi.fn(), listPasskeys: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ currentUser: { id: 'u1', userId: 'u1' } as unknown as UserProfile });
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  auth.logout.mockResolvedValue(undefined);
  auth.listPasskeys.mockResolvedValue([]);
  enc.initialize.mockResolvedValue(undefined);
  enc.revokeDevice.mockResolvedValue(undefined);
  enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: false });
  enc.getDeviceOverview.mockResolvedValue({
    devices: [
      { deviceId: 'd1', platform: 'WEB', displayName: 'This browser', maxEnvelopeVersion: 2, isCurrentDevice: true },
      { deviceId: 'd2', platform: 'IOS', displayName: 'Old iPhone', maxEnvelopeVersion: 2, isCurrentDevice: false },
    ],
    historyStatus: 'holding',
    currentDeviceId: 'd1',
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const wrap = (node: ReactNode) => <ToastProvider>{node}</ToastProvider>;

describe('removing a device', () => {
  it('explains what removal does, then removes the device', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }));
    expect(screen.getByText(REMOVE_DEVICE_COPY.message)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove device' })));
    expect(enc.revokeDevice).toHaveBeenCalledWith('d2');
    expect(auth.logout).not.toHaveBeenCalled();
    expect(await screen.findByText(REMOVE_DEVICE_COPY.removed)).toBeTruthy();
  });

  it('"Also sign out all my other devices" signs out everywhere after the revoke', async () => {
    const order: string[] = [];
    enc.revokeDevice.mockImplementation(async () => void order.push('revoke'));
    auth.logout.mockImplementation(async () => void order.push('global'));
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }));
    fireEvent.click(screen.getByLabelText(new RegExp(REMOVE_DEVICE_COPY.signOutOthers)));
    expect(screen.queryByRole('button', { name: REMOVE_DEVICE_COPY.removeAndStartOver })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove device' })));
    expect(order).toEqual(['revoke', 'global']);
    expect(auth.logout).toHaveBeenCalledWith({ global: true });
    await waitFor(() => expect(useAppStore.getState().currentUser).toBeFalsy());
  });

  it('offers Start over for a lost device', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: REMOVE_DEVICE_COPY.removeAndStartOver })));
    expect(enc.revokeDevice).toHaveBeenCalledWith('d2');
    expect(screen.getByRole('dialog', { name: /Start over with new encryption keys/ })).toBeTruthy();
  });
});

describe('sign-out', () => {
  it('passes "Also remove this device\'s message keys" to the sign-out', () => {
    const onConfirm = vi.fn();
    render(<LogoutConfirmDialog open onStay={() => {}} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: /Log out/ }));
    expect(onConfirm).toHaveBeenLastCalledWith({ removeDeviceKeys: false });
    fireEvent.click(screen.getByLabelText(new RegExp(LOGOUT_COPY.removeKeys)));
    fireEvent.click(screen.getByRole('button', { name: /Log out/ }));
    expect(onConfirm).toHaveBeenLastCalledWith({ removeDeviceKeys: true });
  });
});
