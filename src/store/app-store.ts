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

  // Actions
  setCurrentUser: (user: UserProfile | null) => void;
  setUserState: (state: UserStateSnapshot | null) => void;
  setAuthenticated: (isAuth: boolean) => void;
  bumpRequests: () => void;
  logout: () => void;
}

export const useAppStore = create<AppState>((set) => ({
  // Initial state
  currentUser: null,
  userState: null,
  isAuthenticated: false,
  requestsVersion: 0,

  // Actions
  setCurrentUser: (user) => set({ currentUser: user }),

  setUserState: (userState) => set({ userState }),

  setAuthenticated: (isAuth) => set({ isAuthenticated: isAuth }),

  bumpRequests: () => set((s) => ({ requestsVersion: s.requestsVersion + 1 })),

  logout: () => {
    localStorage.removeItem('id_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('accessToken');
    viewPasses.clear();
    set({
      currentUser: null,
      userState: null,
      isAuthenticated: false,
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
