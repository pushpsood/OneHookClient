// @vitest-environment jsdom
/**
 * Removing a device (OneHookBackend docs/history-restore-plan.md §5.13) and the sign-out option
 * "Also remove this device's message keys" (§5.11).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '../components/common/Toast';
import * as cognitoMod from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';
import { notifyAccountChanged } from '../lib/account-events';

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
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.getByText(REMOVE_DEVICE_COPY.message)).toBeTruthy();
    expect(screen.getByText(REMOVE_DEVICE_COPY.title('Old iPhone'))).toBeTruthy();
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: REMOVE_DEVICE_COPY.confirm })));
    expect(enc.revokeDevice).toHaveBeenCalledWith('d2');
    expect(auth.logout).not.toHaveBeenCalled();
    expect(await screen.findByText(REMOVE_DEVICE_COPY.removed('Old iPhone'))).toBeTruthy();
  });

  it('offers Remove, Start over and Cancel only, never "sign out all my devices"', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
    expect(screen.queryByText(/sign out all my other devices/i)).toBeNull();
    // Removing a device always signs it out (server side) and deletes its keys, and the dialog says so.
    expect(REMOVE_DEVICE_COPY.message).toMatch(/signed out and its message keys are deleted/);
    expect(REMOVE_DEVICE_COPY.message).toMatch(/passkey or a QR code/);
    const buttons = Array.from(dialog.querySelectorAll('button')).map((b) => ({
      name: b.textContent?.trim(),
      id: b.getAttribute('data-track-id'),
      action: b.getAttribute('data-track-action'),
      value: b.getAttribute('data-track-value'),
    }));
    expect(buttons).toEqual([
      { name: 'Cancel', id: 'settings.device_revoke_confirm', action: 'dismiss', value: null },
      { name: REMOVE_DEVICE_COPY.removeAndStartOver, id: 'settings.device_revoke_confirm', action: null, value: 'remove_start_over' },
      { name: REMOVE_DEVICE_COPY.confirm, id: 'settings.device_revoke_confirm', action: null, value: 'remove' },
    ]);
    expect(dialog.innerHTML).not.toContain('remove_sign_out_all');
  });

  it('Remove device never signs this browser out (no Cognito global sign-out)', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: REMOVE_DEVICE_COPY.confirm })));
    expect(enc.revokeDevice).toHaveBeenCalledWith('d2');
    expect(auth.logout).not.toHaveBeenCalled();
    expect(useAppStore.getState().currentUser).toBeTruthy();
  });

  it('Cancel removes nothing', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(enc.revokeDevice).not.toHaveBeenCalled();
  });

  it('re-reads the device list when another device was removed (account change "devices")', async () => {
    render(wrap(<DeviceManagementCard />));
    await screen.findByRole('button', { name: 'Remove' });
    const before = enc.getDeviceOverview.mock.calls.length;
    await act(async () => notifyAccountChanged('devices'));
    await waitFor(() => expect(enc.getDeviceOverview.mock.calls.length).toBe(before + 1));
  });

  it('offers Start over for a lost device', async () => {
    render(wrap(<DeviceManagementCard />));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: REMOVE_DEVICE_COPY.removeAndStartOver })));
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
