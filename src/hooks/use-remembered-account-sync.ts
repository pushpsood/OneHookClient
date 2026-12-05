import { useEffect } from 'react';
import { useAppStore } from '../store/app-store';
import { rememberDisplayName, rememberSignedInAccount } from '../lib/remember-signed-in-account';

/**
 * Remembers the signed-in account on this browser (lib/remembered-accounts.ts) so the sign-in screen
 * can offer "Continue as <name>" with a passkey next time. Every sign-in method ends with
 * `setAuthenticated(true)`, so watching that one flag covers OTP, password, social and passkey
 * sign-in, and a restored session refreshes the entry. Best effort; never blocks or fails sign-in.
 */
export function useRememberedAccountSync(): void {
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const profileId = useAppStore((state) => state.currentUser?.userId || state.currentUser?.id);
  const profileName = useAppStore((state) => state.currentUser?.name);

  useEffect(() => {
    if (isAuthenticated) void rememberSignedInAccount();
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated) rememberDisplayName(profileId, profileName);
  }, [isAuthenticated, profileId, profileName]);
}
