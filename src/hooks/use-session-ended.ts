import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Hub } from 'aws-amplify/utils';
import { getCognitoAuth } from '../lib/cognito-auth';
import { useAppStore } from '../store/app-store';
import { signOutDeletedAccount } from '../lib/delete-account';
import {
  SESSION_CHECK_THROTTLE_MS,
  SESSION_ENDED_COPY,
  claimSessionEnd,
  isSessionRevokedError,
  onSessionEndRequested,
  releaseSessionEnd,
  setSignedOutNotice,
  type SessionEndReason,
} from '../lib/session-ended';
import { onAccountRestricted, restrictedLocationState, type AccountRestriction } from '../lib/account-restricted';

/**
 * Signs this browser out when the session has ended elsewhere (lib/session-ended.ts), with the same
 * full sign-out as the member's own "Sign out" (history key secured then dropped, encryption state
 * reset, Amplify sign-out, store cleared), then shows why on the sign-in screen. When the account is
 * being deleted (`ACCOUNT_CLOSED`) every local trace of it is removed instead, as on the browser that
 * deleted it (lib/delete-account.ts).
 *
 * Listens for, while signed in:
 *  - `requestSessionEnd` (the `ACCOUNT_CLOSED` notification, use-app-notifications.ts; `signed-out`: the
 *    `SIGNED_OUT` notification naming this browser, or a Chat `SIGNED_OUT` refusal, use-chat-refusals.ts);
 *  - `reportAccountRestricted` (lib/account-restricted.ts: the account was suspended or banned; a member
 *    route's 403 `signOut: true`, AppSync `errorInfo.reason`, or the `ACCOUNT_RESTRICTED` notification). It
 *    signs out like `signed-out` (message keys kept) and shows the restricted screen instead of the notice;
 *  - Amplify Hub `tokenRefresh_failure` with `NotAuthorizedException` (any token refresh, anywhere);
 *  - the authoritative Cognito check on mount, and when the tab is shown or the window focused, at
 *    most once per {@link SESSION_CHECK_THROTTLE_MS}.
 */
export function useSessionEnded(userId: string | undefined): void {
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => {
    if (!userId) return;
    let mounted = true;

    const end = async (reason: SessionEndReason, restricted?: Pick<AccountRestriction, 'state' | 'until'>) => {
      if (!claimSessionEnd()) return;
      try {
        if (reason === 'account-closed') {
          // The account is being deleted: nothing of it is kept here, keys included (no point
          // securing a history key for an account that is going away).
          await signOutDeletedAccount({ sub: userId, passkeyUserHandle: null, usernames: [] });
        } else {
          try {
            await getCognitoAuth().logout({ userId });
          } catch (e) {
            console.error('Logout error', e);
          }
        }
        useAppStore.getState().logout();
        if (restricted) {
          // No ticket mid-session: the screen asks the member to verify their number, which yields one.
          navigateRef.current('/login', {
            replace: true,
            state: restrictedLocationState({ ...restricted, subject: 'account', source: 'session' }),
          });
          return;
        }
        setSignedOutNotice(SESSION_ENDED_COPY[reason]);
        navigateRef.current('/login', { replace: true });
      } finally {
        releaseSessionEnd();
      }
    };

    const offRequested = onSessionEndRequested((reason) => void end(reason));
    // Suspended or banned: the same sign-out as `signed-out` (keeps the message keys, and the history-key
    // rule of a sign-out that can no longer ask the server; chat-encryption.ts secureHistoryKeyForSignOut).
    const offRestricted = onAccountRestricted((restriction) => void end('signed-out', restriction));

    const offHub = Hub.listen('auth', ({ payload }) => {
      if (payload.event !== 'tokenRefresh_failure') return;
      const error = (payload as { data?: { error?: unknown } }).data?.error;
      if (isSessionRevokedError(error)) void end('revoked');
    });

    let lastCheck = 0;
    let checking = false;
    const check = () => {
      const now = Date.now();
      if (checking || now - lastCheck < SESSION_CHECK_THROTTLE_MS) return;
      lastCheck = now;
      checking = true;
      void getCognitoAuth()
        .checkSession()
        .then((result) => {
          if (mounted && result === 'revoked') void end('revoked');
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') check();
    };
    check();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', check);

    return () => {
      mounted = false;
      offRequested();
      offRestricted();
      offHub();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', check);
    };
  }, [userId]);
}
