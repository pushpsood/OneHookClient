import { refreshUserStateInStore } from '../hooks/use-api';
import { useAppStore } from '../store/app-store';

/** The swipe response identifies a pending choice. Only State can name a conversation. */
export async function confirmIntroduction(peerId: string): Promise<string | undefined> {
  const member = useAppStore.getState().userState?.userId;
  if (!member) return;
  for (const delay of [0, 1000, 2000, 3000, 4000]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (useAppStore.getState().userState?.userId !== member) return;
    await refreshUserStateInStore();
    const state = useAppStore.getState().userState;
    if (state?.userId !== member) return;
    const committed = state.hooks?.find(
      (h) => h.peerId === peerId && h.origin === 'DISCOVERY' && !h.suspended
    );
    if (committed) return committed.matchId;
    if (state.discoveryPaused) return;
  }
}
