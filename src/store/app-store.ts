import { create } from 'zustand';
import { isPaidSubscriptionTier } from 'onehook-api-client/membership';
import { UserProfile, UserStateSnapshot } from '../types';
import { viewPasses } from '../lib/view-pass';

interface AppState {
  // User state
  currentUser: UserProfile | null;
  /**
   * Authoritative connection state, entitlement and matching mode from the State service
   * (`GET /state/{userId}`). This — not `currentUser` — is the source of truth for the subscription
   * tier, the hooks and whether matching is on.
   */
  userState: UserStateSnapshot | null;
  isAuthenticated: boolean;
  /**
   * Bumped whenever hook requests may have changed (a HOOK_REQUESTED notification, an accept or a
   * decline elsewhere), so every requests view refetches.
   */
  requestsVersion: number;

  /**
   * Conversations Chat says are over (lib/chat-refusals.ts), for this session. `erasedMatchIds`:
   * erased (CONVERSATION_ERASED), so they are dropped from `userState.hooks` even if a State read still
   * lists them; `endedMatchIds`: ended because the other member is deleting their account
   * (CONVERSATION_ENDED), shown read-only until erased.
   */
  erasedMatchIds: ReadonlySet<string>;
  endedMatchIds: ReadonlySet<string>;

  // Actions
  setCurrentUser: (user: UserProfile | null) => void;
  setUserState: (state: UserStateSnapshot | null) => void;
  setAuthenticated: (isAuth: boolean) => void;
  bumpRequests: () => void;
  /** Records an erased conversation and drops it from the hooks. False when it was already recorded. */
  markConversationErased: (matchId: string) => boolean;
  markConversationEnded: (matchId: string) => void;
  logout: () => void;
}

/** The snapshot without the hooks of erased conversations. */
function withoutErased(state: UserStateSnapshot | null, erased: ReadonlySet<string>): UserStateSnapshot | null {
  if (!state || erased.size === 0 || !Array.isArray(state.hooks)) return state;
  const hooks = state.hooks.filter((h) => !erased.has(h.matchId));
  return hooks.length === state.hooks.length ? state : { ...state, hooks };
}

export const useAppStore = create<AppState>((set, get) => ({
  // Initial state
  currentUser: null,
  userState: null,
  isAuthenticated: false,
  requestsVersion: 0,
  erasedMatchIds: new Set<string>(),
  endedMatchIds: new Set<string>(),

  // Actions
  setCurrentUser: (user) => set({ currentUser: user }),

  setUserState: (userState) => set((s) => ({ userState: withoutErased(userState, s.erasedMatchIds) })),

  setAuthenticated: (isAuth) => set({ isAuthenticated: isAuth }),

  bumpRequests: () => set((s) => ({ requestsVersion: s.requestsVersion + 1 })),

  markConversationErased: (matchId) => {
    if (!matchId || get().erasedMatchIds.has(matchId)) return false;
    set((s) => {
      const erasedMatchIds = new Set(s.erasedMatchIds).add(matchId);
      return { erasedMatchIds, userState: withoutErased(s.userState, erasedMatchIds) };
    });
    return true;
  },

  markConversationEnded: (matchId) => {
    if (!matchId || get().endedMatchIds.has(matchId)) return;
    set((s) => ({ endedMatchIds: new Set(s.endedMatchIds).add(matchId) }));
  },

  logout: () => {
    localStorage.removeItem('id_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('accessToken');
    viewPasses.clear();
    set({
      currentUser: null,
      userState: null,
      isAuthenticated: false,
      erasedMatchIds: new Set<string>(),
      endedMatchIds: new Set<string>(),
    });
  },
}));

/**
 * Whether the caller is on a paid tier (Super / Infinity), derived from the authoritative State
 * snapshot via the backend-owned membership catalogue in onehook-api-client.
 *
 * <p>Returns `false` until the snapshot has loaded, so the UI fails closed (shows the free tier)
 * rather than briefly promising a paid tier. This is a presentation decision only — the server
 * independently enforces entitlement on every paid-tier operation.</p>
 */
export function isPaidTier(state: Pick<AppState, 'userState'>): boolean {
  return isPaidSubscriptionTier(state.userState?.subscriptionTier);
}
