import { useEffect } from 'react';
import { useAppStore } from '../store/app-store';
import { resetSharedEncryptionState } from '../lib/chat-encryption';
import { SESSION_ENDED_COPY, setSignedOutNotice } from '../lib/session-ended';
import { onSignedOutElsewhere } from '../lib/sign-out-sync';

/**
 * Follows a sign-out in another tab (lib/sign-out-sync.ts): this tab forgets the account's in-memory
 * keys and signed-in state, and the protected routes send it to the sign-in screen, which says why.
 * Nothing is signed out a second time: the other tab already did that for the whole browser.
 */
export function useSignOutSync(): void {
  useEffect(
    () =>
      onSignedOutElsewhere(() => {
        const store = useAppStore.getState();
        if (!store.isAuthenticated) return;
        resetSharedEncryptionState();
        store.logout();
        setSignedOutNotice(SESSION_ENDED_COPY.revoked);
      }),
    []
  );
}
