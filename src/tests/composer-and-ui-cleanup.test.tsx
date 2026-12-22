// @vitest-environment jsdom
/**
 * Tests for composer placeholder/footer cleanup, Mr.OneHook Context removal,
 * Profile enable-matching switch, and Settings disable-matching switch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MrOneHookPlan } from 'onehook-mr-onehook-client';
import { ToastProvider } from '../components/common/Toast';
import { Composer, MrOneHookChatBody, MrOneHookConversation } from '../features/chat/ChatView';
import { ProfileView } from '../features/profile/ProfileView';
import { PreferencesApi } from '../api/preferences';
import { SettingsView } from '../features/settings/SettingsView';
import { MatchingMode, SubscriptionTier, UserState, type UserProfile, type UserStateSnapshot } from '../types';
import { useAppStore } from '../store/app-store';
import { FREE_PLAN_FALLBACK_LIMITS, type MrOneHookPlanContext } from '../lib/mr-onehook-pro';
import { CHAT_WALLPAPERS } from '../lib/chat-appearance';
import { StateApi } from '../api/state';
import type { UseMrOneHookChat } from '../lib/mr-onehook';

vi.mock('../components/profile/AppearanceCard', () => ({ AppearanceCard: () => null }));
vi.mock('../components/profile/AccountSettingsCard', () => ({ AccountSettingsCard: () => null }));
vi.mock('../components/profile/DeviceManagementCard', () => ({ DeviceManagementCard: () => null }));
vi.mock('../components/profile/SetPasswordCard', () => ({ SetPasswordCard: () => null }));
vi.mock('../features/settings/MatchingTabToggleCard', () => ({ MatchingTabToggleCard: () => null }));

const FREE: MrOneHookPlanContext = {
  plan: MrOneHookPlan.FREE,
  limits: FREE_PLAN_FALLBACK_LIMITS,
  proVisible: true,
};

function makeUser(over: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u1',
    userId: 'u1',
    name: 'Asha',
    displayName: 'Asha',
    age: 28,
    bio: '',
    photos: [],
    prompts: [],
    verified: false,
    ...over,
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
    matching: { status: MatchingMode.ON, generation: 1 },
    selectionRequired: false,
    matchingTabHidden: false,
    ...over,
  };
}

function makeMrOneHookChat(over: Partial<UseMrOneHookChat> = {}): UseMrOneHookChat {
  return {
    noteCard: vi.fn(),
    messages: [],
    loading: false,
    hasError: false,
    mood: null,
    session: null,
    pendingReview: null,
    availability: 'AVAILABLE',
    remainingMessages: undefined,
    send: vi.fn(),
    confirmReview: vi.fn(),
    cancelReview: vi.fn(),
    clear: vi.fn(),
    sessions: [],
    refreshSessions: vi.fn(),
    resumeSession: vi.fn(),
    deleteSession: vi.fn(),
    evictionNotice: null,
    dismissEvictionNotice: vi.fn(),
    replacing: null,
    startReplacingLeastRecent: vi.fn(),
    currentSessionId: null,
    ...over,
  };
}

function installLocalStoragePolyfill() {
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
}

describe('Composer and Mr.OneHook chat cleanup', () => {
  beforeAll(() => {
    installLocalStoragePolyfill();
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
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(() => {
    window.localStorage.clear();
    useAppStore.setState({ userState: makeState(), currentUser: makeUser() });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows "Encrypted message" in the input placeholder and removes footer "Encrypted" / "OneHook AI · Always Here" text', () => {
    const { container } = render(
      <Composer value="" onChange={() => {}} onSend={() => {}} />
    );

    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLInputElement;
    expect(input.placeholder).toBe('Encrypted message');
    expect(container.textContent).not.toContain('Encrypted');
    expect(container.textContent).not.toContain('One Connection at a Time');
    expect(container.textContent).not.toContain('OneHook AI · Always Here');

    // MatchConversation must rely on the default 'Encrypted message' placeholder.
    const here = dirname(fileURLToPath(import.meta.url));
    const chatSrc = readFileSync(resolve(here, '../features/chat/ChatView.tsx'), 'utf8');
    const matchStart = chatSrc.indexOf('export function MatchConversation');
    const mrStart = chatSrc.indexOf('export function MrOneHookConversation');
    const matchBody = chatSrc.slice(matchStart, mrStart);
    expect(matchBody).not.toMatch(/<Composer[^>]*placeholder=/);
  });

  it('removes "Context" scope selector from MrOneHookConversation while keeping Pro header button', () => {
    const { container } = render(
      <ToastProvider>
        <MrOneHookConversation
          currentUser={makeUser()}
          wallpaper={CHAT_WALLPAPERS[0]}
          matches={[]}
          pro={FREE}
          handoff={null}
          onHandoffTaken={() => {}}
        />
      </ToastProvider>
    );

    expect(container.textContent).not.toContain('Context');
    expect(container.textContent).not.toContain('OneHook (product only)');
    expect(container.querySelector('[data-track-id="chat.mr_onehook_scope_open"]')).toBeNull();
    expect(container.querySelector('[data-track-id="chat.mr_onehook_scope_select"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Get Mr OneHook Pro' })).toBeTruthy();
  });

  it('removes "OneHook AI · Always Here" and "Encrypted" footer text in MrOneHookChatBody', () => {
    const { container } = render(
      <ToastProvider>
        <MrOneHookChatBody
          chat={makeMrOneHookChat()}
          currentUserId="u1"
          wallpaper={CHAT_WALLPAPERS[0]}
          pro={FREE}
          scopeType="product"
        />
      </ToastProvider>
    );

    expect(container.textContent).not.toContain('OneHook AI · Always Here');
    expect(container.textContent).not.toContain('Encrypted');
  });
});

describe('Matching toggles in Profile vs Settings', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Profile enable-matching switch is Infinity-only: opens builder when Infinity has no draft, and hides for MUST users', async () => {
    useAppStore.setState({
      userState: makeState({
        subscriptionTier: SubscriptionTier.MUST,
        matching: { status: MatchingMode.OFF, generation: 1 },
      }),
    });
    render(
      <MemoryRouter>
        <ToastProvider>
          <ProfileView user={makeUser()} />
        </ToastProvider>
      </MemoryRouter>
    );
    expect(screen.queryByRole('switch', { name: /Enable matching/i })).toBeNull();
    cleanup();

    useAppStore.setState({
      userState: makeState({
        subscriptionTier: SubscriptionTier.INFINITY,
        matching: { status: MatchingMode.OFF, generation: 1 },
      }),
    });
    const enableSpy = vi.spyOn(StateApi, 'enableMatching').mockResolvedValue({ status: 'ON', generation: 2 } as never);
    vi.spyOn(PreferencesApi, 'activation').mockResolvedValue({ status: 'READY', generation: 2, discoveryAvailable: true } as never);
    vi.spyOn(PreferencesApi, 'get').mockResolvedValue({} as never);
    vi.spyOn(StateApi, 'getUserState').mockResolvedValue(makeState({ matching: { status: MatchingMode.ON, generation: 2 } }));
    const onMatchingChanged = vi.fn();

    render(
      <MemoryRouter>
        <ToastProvider>
          <ProfileView user={makeUser()} onMatchingChanged={onMatchingChanged} />
        </ToastProvider>
      </MemoryRouter>
    );

    const enableSwitch = screen.getByRole('switch', { name: /Enable matching/i });
    fireEvent.click(enableSwitch);
    expect(screen.getByText(/Save Changes/i)).toBeTruthy();

    cleanup();
    render(
      <MemoryRouter>
        <ToastProvider>
          <ProfileView
            user={makeUser({ matchingStatus: 'DRAFT' })}
            onMatchingChanged={onMatchingChanged}
          />
        </ToastProvider>
      </MemoryRouter>
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /Enable matching/i }));
    });
    expect(enableSpy).toHaveBeenCalledTimes(1);
    expect(onMatchingChanged).toHaveBeenCalledTimes(1);
  });

  it('Settings hosts the toggle to disable matching (with confirmation dialog)', () => {
    useAppStore.setState({ userState: makeState({ matching: { status: MatchingMode.ON, generation: 1 } }) });

    render(
      <MemoryRouter>
        <ToastProvider>
          <SettingsView user={makeUser({ matchingStatus: 'ACTIVE' })} onLogout={() => {}} />
        </ToastProvider>
      </MemoryRouter>
    );

    const disableSwitch = screen.getByRole('switch', { name: 'Disable matching' });
    expect(disableSwitch.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(disableSwitch);
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});
