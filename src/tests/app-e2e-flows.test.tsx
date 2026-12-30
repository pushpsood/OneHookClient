// @vitest-environment jsdom
/**
 * Full-dashboard E2E flows across AppContent:
 * - Profile shows only user identity/profile + Enable matching switch when matching is off (hidden when on).
 * - Settings hosts General (Appearance, MatchingTabToggle, InviteFriend, How OneHook works),
 *   Matching (disable matching switch + confirmation), Account (Wallet, Membership, Recovery, Security),
 *   and OneHook AI (Pro, Open chat, On-Device Controls, Privacy, Personalization).
 * - Chat composer shows "Encrypted message" placeholder without "Encrypted" or "OneHook AI · Always Here" footer copy.
 * - Mr.OneHook chat omits "Context" scope selector and clicking Settings -> OneHook AI -> Open chat opens
 *   Mr.OneHook even when an active match hook exists.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import { HookOrigin, MatchingMode, MatchingProfileStatus, SubscriptionTier, UserState, type ChatProfile, type MatchingProfile, type UserStateSnapshot } from '../types';
import { MrOneHookPlan } from 'onehook-mr-onehook-client';
import { ToastProvider } from '../components/common/Toast';
import { AppContent } from '../app/AppContent';
import { ACCOUNT_LOAD_ERROR_COPY } from '../components/common/AccountLoadError';
import { useAppStore } from '../store/app-store';
import { useArchiveStore, useChatActivityStore, useWalletStore } from '../store/archive-store';
import { useMrOneHookProStore } from '../store/mr-onehook-pro-store';
import { loadMrOneHookPrefs } from '../lib/mr-onehook-prefs';
import { StateApi } from '../api/state';
import { ProfileApi } from '../api/profile';
import { IdentityApi } from '../api/identity';
import { MatchingApi } from '../api/matching';
import { LivenessApi } from '../api/liveness';
import { PreferencesApi } from '../api/preferences';
import { ChatApi, ChatMessagingApi } from '../api/chat';
import { LiveLocationApi } from '../api/live-location';
import { PartnerRestrictionsApi } from '../api/rest';
import { ChatEncryptionManager, DeviceRevokedError, handleThisDeviceRemoved, resetSharedEncryptionState } from '../lib/chat-encryption';
import { resetSessionEndedForTests } from '../lib/session-ended';
import { mrOneHookClient } from '../api/external-sdk-clients';
import * as cognitoMod from '../lib/cognito-auth';

vi.mock('../hooks/use-app-notifications', () => ({ useAppNotifications: () => undefined }));
vi.mock('../hooks/use-session-ended', () => ({ useSessionEnded: () => undefined }));
vi.mock('../hooks/use-delivery-receipts', () => ({ useDeliveryReceipts: () => undefined }));
vi.mock('../hooks/use-history-unlock', () => ({ useHistoryUnlock: () => ({ passkeyToUpdate: null, dismissPasskeyUpdate: () => {} }) }));
vi.mock('../hooks/use-view-pass-refreshers', () => ({ useViewPassRefreshers: () => undefined }));
vi.mock('../hooks/use-user-location', () => ({ useUserLocation: () => ({ coords: null }) }));
vi.mock('../app/CallProvider', () => ({
  CallProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useCall: () => ({ active: false, activeMatchId: null, startCall: vi.fn(), historyNonce: 0 }),
}));
vi.mock('../components/chat/KeyRecoveryResponder', () => ({ KeyRecoveryResponder: () => null }));
vi.mock('../components/chat/PasskeyUpdatePrompt', () => ({ PasskeyUpdatePrompt: () => null }));
vi.mock('../components/profile/FaceLivenessInner', () => ({ default: () => null }));

function installDomPolyfills() {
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
  if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
  }
  if (typeof globalThis.CSS === 'undefined') {
    (globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = {
      escape: (s: string) => s,
    };
  } else if (typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS.escape = (s: string) => s;
  }
}

function makeChatProfile(): ChatProfile {
  return {
    userId: 'u1',
    displayName: 'Asha',
    age: 28,
    birthDateOnFile: true,
  };
}

function makeMatchingProfile(status: MatchingProfileStatus = MatchingProfileStatus.DRAFT): MatchingProfile {
  return {
    userId: 'u1',
    status,
    bio: 'Coffee and books',
    gender: 'FEMALE',
    interestedIn: ['MALE'],
    pictures: ['p1.jpg', 'p2.jpg', 'p3.jpg'],
    prompts: [],
    moderationStatus: 'APPROVED',
  };
}

function makeState(over: Partial<UserStateSnapshot> = {}): UserStateSnapshot {
  return {
    userId: 'u1',
    state: UserState.AVAILABLE,
    activeConnections: 0,
    subscriptionTier: SubscriptionTier.MUST,
    hooks: [],
    effectiveCapacity: 1,
    discoveryPaused: false,
    matching: { status: MatchingMode.OFF, generation: 1 },
    selectionRequired: false,
    matchingTabHidden: false,
    ...over,
  };
}

describe('Full AppContent E2E flows', () => {
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    installDomPolyfills();
  });

  beforeEach(() => {
    window.localStorage.clear();
    useArchiveStore.setState({ list: null, loading: false });
    useWalletStore.setState({ wallet: null, loading: false, boosting: false });
    useChatActivityStore.setState({ unreadMatchIds: new Set(), hasNewActivity: false });
    useMrOneHookProStore.setState({
      status: { plan: MrOneHookPlan.FREE, proVisible: true, limits: { maxSessions: 1, maxMessagesPerDay: 10, maxAttachmentsPerMessage: 3, maxAttachmentBytes: 5_242_880 } } as never,
      availability: 'ready',
    });

    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      getCurrentUser: vi.fn().mockResolvedValue({ username: 'u1', email: 'asha@onehook.club', sub: 'u1' }),
      listWebAuthnCredentials: vi.fn().mockResolvedValue([]),
      refreshAccessToken: vi.fn().mockResolvedValue(undefined),
    } as never);
    vi.spyOn(IdentityApi, 'getUser').mockResolvedValue({ userId: 'u1', email: 'asha@onehook.club' } as never);
    vi.spyOn(IdentityApi, 'listMyInvites').mockResolvedValue({
      invites: [],
      allowance: { canGenerate: true, usesPerInvite: 1, validityDays: 14 },
    } as never);
    vi.spyOn(StateApi, 'getWallet').mockResolvedValue({
      boosts: 2,
      roses: 3,
      archives: 1,
      roseDailyLimit: 5,
      products: [],
    });
    vi.spyOn(StateApi, 'listArchives').mockResolvedValue({
      archives: [],
      allowance: { planIncluded: 1, planUsed: 0, purchased: 1, includedLeft: 1, includedPerRefill: 1 },
    } as never);
    vi.spyOn(StateApi, 'listBlocks').mockResolvedValue([]);
    vi.spyOn(StateApi, 'listIncomingRequests').mockResolvedValue({ requests: [] } as never);
    vi.spyOn(StateApi, 'listOutgoingRequests').mockResolvedValue({ requests: [] } as never);
    vi.spyOn(MatchingApi, 'rosesRemaining').mockResolvedValue({ remaining: 3 } as never);
    vi.spyOn(MatchingApi, 'discover').mockResolvedValue({ candidates: [] } as never);
    vi.spyOn(LivenessApi, 'getStatus').mockResolvedValue({ status: 'NONE' } as never);
    vi.spyOn(PreferencesApi, 'activation').mockResolvedValue({ status: 'READY', generation: 2, discoveryAvailable: true } as never);
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({ minAge: 22, maxAge: 35, maxDistanceKm: 50, interestedInGenders: ['MALE'] } as never);
    vi.spyOn(PartnerRestrictionsApi, 'get').mockResolvedValue({ screenshotBlock: false, askMrOneHookAllowed: true } as never);
    vi.spyOn(ChatApi, 'getHistoryState').mockResolvedValue({ epoch: 1, hasRecovery: false } as never);
    vi.spyOn(ChatMessagingApi, 'getMessages').mockResolvedValue([]);
    vi.spyOn(ChatMessagingApi, 'getStarredMessages').mockResolvedValue([]);
    vi.spyOn(ChatMessagingApi, 'subscribeToNewMessages').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToStatusUpdates').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToDeletions').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToReactions').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToTyping').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToPresence').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'subscribeToScreenshots').mockImplementation(() => () => {});
    vi.spyOn(ChatMessagingApi, 'updatePresence').mockResolvedValue(undefined as never);
    vi.spyOn(LiveLocationApi, 'getLiveLocations').mockResolvedValue([]);
    vi.spyOn(LiveLocationApi, 'subscribe').mockImplementation(() => () => {});
    vi.spyOn(ChatEncryptionManager.prototype, 'initialize').mockResolvedValue(undefined as never);
    vi.spyOn(ChatEncryptionManager.prototype, 'ensureSession').mockResolvedValue(undefined as never);
    vi.spyOn(mrOneHookClient, 'listChatSessions').mockResolvedValue({ sessions: [] } as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('runs Profile enable toggle -> Settings moved cards & disable toggle -> Open Mr.OneHook chat while hooked -> Match composer placeholder', async () => {
    let serverState = makeState({
      subscriptionTier: SubscriptionTier.INFINITY,
      matching: { status: MatchingMode.OFF, generation: 1 },
    });
    let serverMatching: MatchingProfile | undefined = undefined;

    vi.spyOn(StateApi, 'getUserState').mockImplementation(async () => serverState);
    vi.spyOn(ProfileApi, 'getMine').mockImplementation(async () => ({
      chat: makeChatProfile(),
      ...(serverMatching ? { matching: serverMatching } : {}),
    }));
    vi.spyOn(ProfileApi, 'upsertMatching').mockImplementation(async () => {
      serverMatching = makeMatchingProfile(MatchingProfileStatus.DRAFT);
      return serverMatching as never;
    });
    vi.spyOn(StateApi, 'enableMatching').mockImplementation(async () => {
      serverMatching = makeMatchingProfile(MatchingProfileStatus.ACTIVE);
      serverState = makeState({
        subscriptionTier: SubscriptionTier.INFINITY,
        matching: { status: MatchingMode.ON, generation: 2 },
        hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
        activeConnections: 1,
      });
      return { status: MatchingMode.ON, generation: 2 } as never;
    });
    vi.spyOn(StateApi, 'disableMatching').mockImplementation(async () => {
      serverState = makeState({
        subscriptionTier: SubscriptionTier.INFINITY,
        matching: { status: MatchingMode.OFF, generation: 2 },
        hooks: [{ matchId: 'match-1', peerId: 'peer-1', origin: HookOrigin.DISCOVERY, hookedAt: 1_700_000_000, suspended: false }],
        activeConnections: 1,
      });
      return {} as never;
    });
    vi.spyOn(ProfileApi, 'getChat').mockResolvedValue({
      userId: 'peer-1',
      displayName: 'Riya',
      age: 27,
    } as never);

    useAppStore.setState({
      isAuthenticated: true,
      userState: serverState,
      currentUser: { id: 'u1', userId: 'u1', name: 'Asha', displayName: 'Asha', age: 28, bio: '', photos: [], prompts: [], verified: false },
    });

    const { container } = render(
      <MemoryRouter>
        <ToastProvider>
          <AppContent />
        </ToastProvider>
      </MemoryRouter>
    );

    // Wait for initial AppContent profile fetch to complete so the dashboard renders.
    const profileNavButtons = await screen.findAllByRole('button', { name: 'Profile' });

    // 1. Navigate to Profile via bottom/sidebar tab -> Profile has only user identity + Enable matching toggle.
    await act(async () => {
      fireEvent.click(profileNavButtons[0]);
    });
    await waitFor(() => expect(screen.getByText('Your chat profile')).toBeTruthy());
    expect(screen.getByText(/^Infinity$/i).closest('header')).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: 'Profile sections' })).toBeNull();
    expect(screen.queryByText('Invite a friend')).toBeNull();
    expect(screen.queryByText('How OneHook works')).toBeNull();
    expect(screen.queryByText('Account recovery')).toBeNull();

    // Flipping Enable matching without a draft opens the matching profile builder.
    fireEvent.click(screen.getByRole('switch', { name: /Enable matching/i }));
    const saveBtn = screen.getByRole('button', { name: 'Save Changes', description: /New draft.*Matching profile/ });

    // Save the draft matching profile through the real form action -> refetches profile as DRAFT.
    await act(async () => {
      fireEvent.click(saveBtn);
    });
    await waitFor(() => expect(screen.getByText(/Draft: nobody can see it/i)).toBeTruthy());

    // Now flip Enable matching toggle in Profile -> turns matching ON and hides the toggle.
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /Enable matching/i }));
    });
    await waitFor(() => expect(useAppStore.getState().userState?.matching.status).toBe(MatchingMode.ON));
    await waitFor(() => expect(screen.queryByRole('switch', { name: /Enable matching/i })).toBeNull());
    // Profile must NOT have a toggle to disable matching.
    expect(screen.queryByRole('switch', { name: /Disable matching/i })).toBeNull();

    // 2. Navigate to Settings -> verify top section selector separates General, Account & Mr.OneHook cleanly.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Settings' })[0]);
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy());
    const sections = screen.getByRole('tablist', { name: 'Settings sections' });
    const picker = screen.getByRole('combobox', { name: 'Settings section' });
    expect(sections.closest('header')).toBeTruthy();
    expect(picker.closest('header')).toBe(sections.closest('header'));
    fireEvent.keyDown(screen.getByRole('tab', { name: 'General' }), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Mr.OneHook' }));
    expect(picker).toHaveProperty('value', 'mr_onehook');
    fireEvent.change(picker, { target: { value: 'general' } });
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Invite a friend')).toBeTruthy();
    expect(screen.getByText('How OneHook works')).toBeTruthy();
    expect(screen.queryByText('Your Wallet')).toBeNull();
    expect(screen.queryByText('Personalization')).toBeNull();

    // Open How OneHook works tour from Settings -> General, then close it.
    fireEvent.click(screen.getByRole('button', { name: 'Open tour' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close walkthrough' }));

    // Switch to Account section -> verify Wallet, Recovery, and Sign out of all other devices.
    fireEvent.click(screen.getByRole('tab', { name: 'Account' }));
    expect(screen.getByText('Your Wallet')).toBeTruthy();
    expect(screen.getByText('Account recovery')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out of all other devices' })).toBeTruthy();

    // Open WalletSheet from Settings -> Account -> Your Wallet tile, then close it.
    fireEvent.click(screen.getByRole('button', { name: /Boosts/i }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Close/i }));

    // Open Account recovery modal from Settings -> Account, then dismiss it.
    fireEvent.click(screen.getByRole('button', { name: /Account recovery/i }));
    expect(await screen.findByRole('dialog', { name: /Account recovery/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Close$/i }));

    // Switch to Mr.OneHook section -> Personalization & How Mr.OneHook works tour.
    fireEvent.click(screen.getByRole('tab', { name: 'Mr.OneHook' }));
    expect(screen.getByText('Personalization')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'How Mr.OneHook works' }));
    expect(await screen.findByRole('dialog', { name: 'How Mr.OneHook works' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Close$/i }));

    const askPref = screen.getByRole('checkbox', { name: /in message menus/i }) as HTMLInputElement;
    expect(askPref.checked).toBe(true);
    fireEvent.click(askPref);
    expect(loadMrOneHookPrefs('u1').asksInMessageMenus).toBe(false);

    // 3. Click "Open chat" under Settings -> Mr.OneHook while hooked to match-1 -> opens Mr.OneHook chat!
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Open chat/i }));
    });
    await waitFor(() => expect(screen.getByPlaceholderText('Ask Mr.OneHook…')).toBeTruthy());
    expect(container.textContent).not.toContain('Context');
    expect(container.textContent).not.toContain('OneHook (product only)');
    expect(container.textContent).not.toContain('OneHook AI · Always Here');
    expect(container.textContent).not.toContain('Encrypted');

    // 4. Switch to match-1 in Chats -> verify composer has "Encrypted message" placeholder & clean footer.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Mr\.OneHook.*Open conversation picker/i }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByText('Riya'));
    });
    const matchInput = (await screen.findByPlaceholderText('Encrypted message')) as HTMLInputElement;
    expect(matchInput).toBeTruthy();
    expect(container.textContent).not.toContain('One Connection at a Time');
    expect(container.textContent).not.toContain('Encrypted');

    // 5. Return to Settings and turn matching off via the Settings-only Disable matching switch + dialog.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Settings' })[0]);
    });
    const disableSwitch = await screen.findByRole('switch', { name: 'Disable matching' });
    expect(disableSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(disableSwitch);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Turn off and erase/i }));
    });
    await waitFor(() => expect(useAppStore.getState().userState?.matching.status).toBe(MatchingMode.OFF));
  });

  it('a removed device (DEVICE_REMOVED for this browser) signs out at once, like DEVICE_REVOKED', async () => {
    resetSharedEncryptionState();
    resetSessionEndedForTests();
    const logout = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(cognitoMod, 'getCognitoAuth').mockReturnValue({
      getCurrentUser: vi.fn().mockResolvedValue({ username: 'u1', sub: 'u1' }),
      listWebAuthnCredentials: vi.fn().mockResolvedValue([]),
      refreshAccessToken: vi.fn().mockResolvedValue(undefined),
      logout,
    } as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(makeState());
    vi.spyOn(ProfileApi, 'getMine').mockResolvedValue({ chat: makeChatProfile() } as never);
    useAppStore.setState({
      isAuthenticated: true,
      userState: makeState(),
      currentUser: { id: 'u1', userId: 'u1', name: 'Asha', displayName: 'Asha', age: 28, bio: '', photos: [], prompts: [], verified: false },
    });
    render(
      <MemoryRouter>
        <ToastProvider>
          <AppContent />
        </ToastProvider>
      </MemoryRouter>
    );
    await screen.findAllByRole('button', { name: 'Profile' });

    // lib/device-removed.ts takes this path when the notification names this browser's device id.
    await act(async () => {
      await handleThisDeviceRemoved('u1');
    });
    await waitFor(() => expect(logout).toHaveBeenCalledWith({ keysAlreadyGone: true }));
    expect(logout).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(useAppStore.getState().currentUser).toBeFalsy());
    expect(await screen.findByText(new DeviceRevokedError().message)).toBeTruthy();

    // Delivered again: no second sign-out.
    await act(async () => {
      await handleThisDeviceRemoved('u1');
    });
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('a failed profile read shows Try Again and never sends a member past onboarding to the wizard', async () => {
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(makeState());
    const getMine = vi
      .spyOn(ProfileApi, 'getMine')
      .mockRejectedValue(
        Object.assign(new Error('UnknownError'), { code: 'INTERNAL_ERROR', error: '', $metadata: { httpStatusCode: 500 } })
      );
    useAppStore.setState({ isAuthenticated: true, userState: makeState(), currentUser: null });

    render(
      <MemoryRouter initialEntries={['/app']}>
        <ToastProvider>
          <Routes>
            <Route path="/app" element={<AppContent />} />
            <Route path="/onboarding" element={<div>WIZARD</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    );

    expect(await screen.findByText(ACCOUNT_LOAD_ERROR_COPY.profileTitle)).toBeTruthy();
    expect(screen.queryByText('WIZARD')).toBeNull();
    expect(screen.queryByText('UnknownError')).toBeNull();
    const calls = getMine.mock.calls.length;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try Again' })));
    expect(getMine.mock.calls.length).toBeGreaterThan(calls);
    expect(screen.queryByText('WIZARD')).toBeNull();
  });
});
