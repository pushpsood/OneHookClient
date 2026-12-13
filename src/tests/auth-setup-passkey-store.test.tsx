// @vitest-environment jsdom
/**
 * Sign-up passkey step (components/auth/AuthSetupWizard.tsx): after the passkey is created, the key is
 * stored in it without a popup. With the tap's activation still there (Chrome) the second prompt starts
 * at once, the reason inline; without it (Safari, or no navigator.userActivation) one inline
 * "Save messages to this passkey" tap starts it. "Not now" keeps "doesn't restore messages yet".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/common/Toast';
import * as cognitoMod from '../lib/cognito-auth';
import { IdentityApi } from '../api/identity';

vi.mock('../lib/passkey-blob', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/passkey-blob')>()),
  canCreatePasskeyHere: async () => true,
}));

vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: () => false,
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));

const enc = vi.hoisted(() => ({
  initialize: vi.fn(),
  passkeyRecords: vi.fn(),
  storeKeyInPasskey: vi.fn(),
  recordPasskeySignInOnly: vi.fn(),
}));
vi.mock('../lib/chat-encryption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-encryption')>();
  class FakeManager {
    initialize = enc.initialize;
    passkeyRecords = enc.passkeyRecords;
    storeKeyInPasskey = enc.storeKeyInPasskey;
    recordPasskeySignInOnly = enc.recordPasskeySignInOnly;
  }
  return { ...actual, ChatEncryptionManager: FakeManager };
});

import { AuthSetupWizard } from '../components/auth/AuthSetupWizard';
import { RECOVERY_COPY } from '../lib/account-recovery';

const auth = { getCurrentUser: vi.fn(), listPasskeys: vi.fn(), registerPasskey: vi.fn() };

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
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue(auth as never);
  vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1' } as never);
  auth.getCurrentUser.mockResolvedValue({ username: 'u1', email: '', sub: 'u1' });
  auth.listPasskeys.mockResolvedValue([]);
  auth.registerPasskey.mockResolvedValue({ credentialId: 'cred-N', largeBlobSupported: true });
  enc.initialize.mockResolvedValue(undefined);
  enc.passkeyRecords.mockResolvedValue({ activeEpoch: 1, records: [], holdsActiveKey: true });
  enc.storeKeyInPasskey.mockResolvedValue({ result: 'written', credentialId: 'cred-N' });
});

afterEach(() => {
  cleanup();
  delete (navigator as { userActivation?: unknown }).userActivation;
  vi.restoreAllMocks();
});

function withActivation(isActive: boolean) {
  Object.defineProperty(navigator, 'userActivation', {
    configurable: true,
    get: () => ({ isActive }),
  });
}

async function openPasskeyStep() {
  render(
    <MemoryRouter>
      <ToastProvider>
        <AuthSetupWizard />
      </ToastProvider>
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Skip' }));
  return screen.findByRole('button', { name: 'Create Passkey' });
}

describe('sign-up: saving messages to the new passkey', () => {
  it('with activation, stores the key right after the passkey is created: no popup, no extra tap', async () => {
    withActivation(true);
    let finishWrite!: (value: { result: 'written'; credentialId: string }) => void;
    enc.storeKeyInPasskey.mockReturnValue(new Promise((resolve) => (finishWrite = resolve)));
    const create = await openPasskeyStep();

    await act(async () => fireEvent.click(create));
    await waitFor(() => expect(enc.storeKeyInPasskey).toHaveBeenCalledWith('cred-N'));
    expect(screen.getByTestId('passkey-store-message').textContent).toBe(RECOVERY_COPY.saving);
    expect(screen.queryByRole('button', { name: RECOVERY_COPY.saveButton })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => finishWrite({ result: 'written', credentialId: 'cred-N' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/app', { replace: true }));
  });

  it('without activation, shows the reason inline with one save button; its tap stores the key', async () => {
    withActivation(false);
    const create = await openPasskeyStep();

    await act(async () => fireEvent.click(create));
    const save = await screen.findByRole('button', { name: RECOVERY_COPY.saveButton });
    expect(screen.getByTestId('passkey-store-message').textContent).toBe(
      RECOVERY_COPY.secondPrompt
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(enc.storeKeyInPasskey).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(save));
    expect(enc.storeKeyInPasskey).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/app', { replace: true }));
  });

  it('a refused immediate attempt falls back to the save button once; "Not now" keeps "doesn’t restore yet"', async () => {
    withActivation(true);
    enc.storeKeyInPasskey.mockResolvedValue({ result: 'cancelled', credentialId: null });
    const create = await openPasskeyStep();

    await act(async () => fireEvent.click(create));
    expect(await screen.findByRole('button', { name: RECOVERY_COPY.saveButton })).toBeTruthy();
    expect(enc.storeKeyInPasskey).toHaveBeenCalledTimes(1);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Not now' })));
    expect(await screen.findByText(RECOVERY_COPY.notStored)).toBeTruthy();
    expect(enc.storeKeyInPasskey).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/app', { replace: true }));
  });
});
