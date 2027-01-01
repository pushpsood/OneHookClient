// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { BlockReason } from 'onehook-api-client';
import { ToastProvider } from '../components/common/Toast';
import { Login } from '../components/auth/Login';
import { AccountSettingsCard } from '../components/profile/AccountSettingsCard';
import { LivenessVerification } from '../components/profile/LivenessVerification';
import { MembershipCompareModal } from '../features/profile/MembershipCompareModal';
import { ProfileView } from '../features/profile/ProfileView';
import { SettingsView } from '../features/settings/SettingsView';
import { SafetyBlockedDialog } from '../features/profile/SafetyBlockedDialog';
import { IdentityApi } from '../api/identity';
import { LivenessApi } from '../api/liveness';
import { ProfileApi } from '../api/profile';
import { StateApi } from '../api/state';
import * as cognitoMod from '../lib/cognito-auth';
import { loadMrOneHookPrefs } from '../lib/mr-onehook-prefs';
import { useAppStore } from '../store/app-store';
import { useArchiveStore, useWalletStore } from '../store/archive-store';

// These flows exercise the real passkey buttons, which the app replaces with a "Not available locally"
// placeholder on localhost (jsdom's default host). Pretend to be the deployed site.
vi.mock('../lib/local-dev', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/local-dev')>()),
  isLocalDevHost: () => false,
}));
import {
  MatchingMode,
  MatchingProfileStatus,
  SubscriptionTier,
  UserState,
  type UserProfile,
  type UserStateSnapshot,
} from '../types';

vi.mock('../components/profile/FaceLivenessInner', () => ({
  default: ({ onAnalysisComplete }: { onAnalysisComplete: () => Promise<void> | void }) => (
    <button type="button" onClick={() => void onAnalysisComplete()}>
      Complete Mock Scan
    </button>
  ),
}));

beforeAll(() => {
  if (typeof window !== 'undefined' && typeof window.localStorage?.setItem !== 'function') {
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
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.CSS === 'undefined') {
    (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = {
      escape: (s: string) => s,
    };
  } else if (typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS.escape = (s: string) => s;
  }
  if (typeof HTMLDialogElement !== 'undefined') {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
  }
});

function wrap(node: ReactNode) {
  return (
    <MemoryRouter>
      <ToastProvider>{node}</ToastProvider>
    </MemoryRouter>
  );
}

function makeState(over: Partial<UserStateSnapshot> = {}): UserStateSnapshot {
  return {
    userId: 'u1',
    state: UserState.AVAILABLE,
    activeConnections: 0,
    subscriptionTier: SubscriptionTier.MUST,
    effectiveCapacity: 1,
    selectionRequired: false,
    discoveryPaused: false,
    matching: { status: MatchingMode.ON, generation: 1 },
    matchingTabHidden: false,
    hooks: [],
    ...over,
  };
}

function makeUser(over: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u1',
    userId: 'u1',
    name: 'Asha',
    displayName: 'Asha',
    photos: [],
    age: 29,
    birthDetails: { date: '1996-05-10' },
    birthDateOnFile: true,
    matchingStatus: MatchingProfileStatus.ACTIVE,
    ...over,
  };
}

describe('Profile Hub, Settings & Security end-to-end flows', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useAppStore.setState({ userState: makeState(), currentUser: makeUser() });
    useArchiveStore.setState({ list: null, loading: false });
    useWalletStore.setState({ wallet: null, loading: false, boosting: false });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('keeps Profile strictly to profile details while Settings hosts General/Mr.OneHook controls and refreshes membership comparison', async () => {
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue({
      boosts: 0,
      roses: 0,
      archives: 0,
      roseDailyLimit: 0,
      products: [],
    });
    const refreshStateSpy = vi.spyOn(StateApi, 'getUserState').mockResolvedValue(makeState());
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      refreshAccessToken: vi.fn().mockResolvedValue(undefined),
    } as never);

    render(wrap(<ProfileView user={makeUser()} />));

    // Profile no longer shows the General / Profile / Mr.OneHook segmented tabs, invites, recovery, or disable matching.
    expect(screen.queryByRole('tablist', { name: 'Profile sections' })).toBeNull();
    expect(screen.queryByText('Invite a friend')).toBeNull();
    expect(screen.queryByText(/How OneHook works/i)).toBeNull();
    expect(screen.queryByText('Account recovery')).toBeNull();
    expect(screen.queryByRole('switch', { name: /Disable matching/i })).toBeNull();

    cleanup();
    render(wrap(<SettingsView user={makeUser()} onLogout={() => {}} onOpenMrOneHookChat={() => {}} />));

    const share = () => screen.getByRole('switch', { name: 'Share matching load times' });
    const privacy = () => fireEvent.click(screen.getByRole('tab', { name: 'Privacy' }));
    privacy();
    expect(share().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(share());
    fireEvent.click(screen.getByRole('tab', { name: 'General' }));
    privacy();
    expect(share().getAttribute('aria-checked')).toBe('true');
    fireEvent.click(share());
    expect(share().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('tab', { name: 'General' }));

    // Top selector separates General, Account, and Mr.OneHook cleanly.
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('How OneHook works')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Disable matching' })).toBeTruthy();
    expect(screen.queryByText('Account recovery')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    expect(screen.getByText('Account recovery')).toBeTruthy();
    expect(screen.queryByText('How OneHook works')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Mr.OneHook' }));
    const toggle = screen.getByRole('checkbox', { name: /in message menus/i }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(loadMrOneHookPrefs('u1').asksInMessageMenus).toBe(false);

    cleanup();
    render(wrap(<MembershipCompareModal open onClose={() => {}} />));
    fireEvent.click(screen.getByRole('tab', { name: /Monthly/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Refresh my membership/i }));
    });
    expect(refreshStateSpy).toHaveBeenCalled();
  });

  it('shows enable-matching toggle in Profile and hides wallet/membership summary in Settings while matching is off', () => {
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue({
      boosts: 0,
      roses: 0,
      archives: 0,
      roseDailyLimit: 0,
      products: [],
    });
    useAppStore.setState({
      userState: makeState({
        subscriptionTier: SubscriptionTier.INFINITY,
        matching: { status: MatchingMode.OFF, generation: 1 },
      }),
    });

    render(wrap(<ProfileView user={makeUser()} />));

    const enableSwitch = screen.getByRole('switch', { name: /Enable matching/i });
    expect(enableSwitch.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText('Invite a friend')).toBeNull();

    cleanup();
    const { container } = render(wrap(<SettingsView user={makeUser()} onLogout={() => {}} />));

    expect(container.textContent).toContain('Invite a friend');
    expect(container.textContent).toContain('How OneHook works');
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    expect(container.textContent).not.toContain('Your Wallet');
    expect(container.textContent).not.toContain('Boosts');
    expect(container.textContent).not.toContain('Roses');
    expect(container.textContent).not.toMatch(/refresh membership/i);
  });

  it('loads blocked accounts and removes an account after explicit confirmation', async () => {
    vi.spyOn(StateApi, 'listBlocks').mockResolvedValue([
      {
        blockedUserId: 'bad1',
        displayName: 'Blocked Person',
        reason: BlockReason.SPAM,
        createdAt: 1_700_000_000,
      },
    ]);
    vi.spyOn(ProfileApi, 'getChat').mockResolvedValue({ displayName: 'Blocked Person' } as never);
    const unblockSpy = vi.spyOn(StateApi, 'unblockUser').mockResolvedValue(undefined);

    render(wrap(<SafetyBlockedDialog open onClose={() => {}} />));
    await waitFor(() => expect(screen.getByText('Blocked Person')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /^Unblock$/i }));
    const confirmBtns = screen.getAllByRole('button', { name: /^Unblock$/i });
    await act(async () => {
      fireEvent.click(confirmBtns[confirmBtns.length - 1]);
    });
    expect(unblockSpy).toHaveBeenCalledWith('bad1');
    await waitFor(() => expect(screen.getByText(/No blocked accounts/i)).toBeTruthy());
  });

  it('completes phone update via OTP form and unlinks linked social provider with confirmation', async () => {
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      getCurrentUser: vi.fn().mockResolvedValue({ username: 'u1', email: 'a@b.com', sub: 'u1' }),
    } as never);
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({
      userId: 'u1',
      email: 'a@b.com',
      phoneNumber: '+14155550101',
      googleId: 'g-sub-1',
      googleEmail: 'asha@gmail.com',
    } as never);
    const reqOtpSpy = vi.spyOn(IdentityApi, 'requestPhoneUpdateOtp').mockResolvedValue({} as never);
    const updatePhoneSpy = vi.spyOn(IdentityApi, 'updatePhoneNumber').mockResolvedValue({} as never);
    const unlinkSpy = vi.spyOn(IdentityApi, 'unlinkSocial').mockResolvedValue({} as never);

    render(wrap(<AccountSettingsCard />));
    await waitFor(() => expect(screen.getByText(/\+14155550101/)).toBeTruthy());

    // Unlink Google flow
    fireEvent.click(screen.getByRole('button', { name: /Unlink Google/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Unlink$/i }));
    });
    expect(unlinkSpy).toHaveBeenCalledWith('GOOGLE');

    // Update phone flow
    fireEvent.click(screen.getByRole('button', { name: /^Change$/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Send code/i }));
    });
    expect(reqOtpSpy).toHaveBeenCalledWith('+14155550101');

    const otpInput = await screen.findByLabelText(/Verification code/i);
    fireEvent.change(otpInput, { target: { value: '123456' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Verify$/i }));
    });
    expect(updatePhoneSpy).toHaveBeenCalledWith('+14155550101', '123456');
  });

  it('waits for the profile to confirm the avatar before showing Verified', async () => {
    vi.spyOn(LivenessApi, 'getStatus').mockResolvedValue({ status: 'APPROVED' });
    const refresh = vi.fn();
    const view = render(wrap(<LivenessVerification verified={false} onVerified={refresh} />));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/^Verified$/)).toBeNull();
    view.rerender(wrap(<LivenessVerification verified onVerified={refresh} />));
    expect(await screen.findByText(/^Verified$/)).toBeTruthy();
  });

  it('shows the failed avatar check and retry time even when cached verification is true', async () => {
    vi.spyOn(LivenessApi, 'getStatus').mockResolvedValue({
      status: 'FACE_MATCH_FAILED', nextScanAt: Math.floor(Date.now() / 1000) + 300, scansLeftToday: 0,
    });
    render(wrap(<LivenessVerification verified />));
    expect(await screen.findByText('No Match')).toBeTruthy();
    expect(screen.queryByText(/^Verified$/)).toBeNull();
    expect(screen.getByText(/Scan limit reached/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Try again/i })).toBeNull();
  });

  it.each([
    [403, 'FORBIDDEN', 'Account deletion is in progress.', false],
    [409, 'MATCHING_ERASING', 'Your matching profile is being erased.', false],
    [409, 'CONFLICT', 'Reload your profile before starting verification.', true],
    [500, 'INTERNAL_ERROR', 'Profile service unavailable. Please try again.', true],
  ] as const)('handles face scan refusal %s %s', async (status, code, message, retryable) => {
    vi.spyOn(LivenessApi, 'getStatus').mockResolvedValue({ status: 'NONE' });
    const create = vi.spyOn(LivenessApi, 'createSession').mockRejectedValue({
      $metadata: { httpStatusCode: status }, code, error: message,
    });
    const stop = vi.fn();
    const oldMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }) },
    });
    try {
      render(wrap(<LivenessVerification verified={false} />));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /Verify with a selfie/i }));
      });
      expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: /Verify with a selfie/i })).toBeNull();
      const retry = screen.queryByRole('button', { name: /^Retry$/i });
      expect(Boolean(retry)).toBe(retryable);
      if (retry) {
        await act(async () => { fireEvent.click(retry); });
        expect(create).toHaveBeenCalledTimes(2);
      }
    } finally {
      if (oldMedia) Object.defineProperty(navigator, 'mediaDevices', oldMedia);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('completes liveness session evaluation and supports WebAuthn passkey sign-in', async () => {
    const createSpy = vi.spyOn(LivenessApi, 'createSession').mockResolvedValue({ sessionId: 'sess-123' });
    const completeSpy = vi
      .spyOn(LivenessApi, 'completeSession')
      .mockResolvedValue({ status: 'PROCESSING' } as never);
    vi.spyOn(LivenessApi, 'getStatus')
      .mockResolvedValueOnce({ status: 'NONE' })
      .mockResolvedValueOnce({ status: 'PENDING' })
      .mockResolvedValue({ status: 'APPROVED' });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: () => {} }] }),
      },
    });
    const onVerified = vi.fn();

    render(wrap(<LivenessVerification verified={false} onVerified={onVerified} />));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Verify with a selfie/i }));
    });
    await waitFor(() => expect(createSpy).toHaveBeenCalled());
    const completeBtn = await screen.findByRole('button', { name: 'Complete Mock Scan' });
    await act(async () => {
      fireEvent.click(completeBtn);
    });
    expect(completeSpy).toHaveBeenCalledWith('sess-123');
    expect(await screen.findByText('Verification under review')).toBeTruthy();
    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(screen.queryByText(/^Verified$/)).toBeNull();

    cleanup();
    const passkeySpy = vi.fn().mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      // "Use a Passkey" starts the passkey sign-in for the typed identifier (no first-factor probe).
      loginWithPasskey: passkeySpy,
    } as never);

    render(wrap(<Login />));
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    const emailInput = screen.getByLabelText('Email') as HTMLInputElement;
    // The email tab suggests the browser's saved email addresses.
    expect(emailInput.getAttribute('autocomplete')).toBe('email');

    fireEvent.change(emailInput, { target: { value: 'asha@onehook.club' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Use a Passkey/i }));
    });
    expect(passkeySpy).toHaveBeenCalledWith('asha@onehook.club');
  });
});
