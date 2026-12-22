import { useEffect, useRef } from 'react';
import { NotificationsApi } from '../api/notifications';
import {
  NotificationDedupStore,
  notificationEffect,
  type AppNotificationDestination,
  type NotificationEffect,
} from '../lib/notification-effects';
import { useAppStore } from '../store/app-store';
import { clearChatActivity, noteChatActivity, refreshArchives } from '../store/archive-store';
import { onConversationClosed } from '../lib/chat-refusals';
import { useOptionalToast } from '../components/common/Toast';
import { refreshUserStateInStore } from './use-api';
import { requestSessionEnd } from '../lib/session-ended';
import { applyDeviceRemoved, applyDeviceSignedOut } from '../lib/device-removed';
import { reportAccountRestricted } from '../lib/account-restricted';

/**
 * Listens to the member's in-app notifications while the app shell is mounted and applies each one
 * (lib/notification-effects.ts): deduplicates repeat deliveries, refreshes state / requests /
 * archives / likes / chat activity badges, refreshes profile when requested, and surfaces a toast.
 * `ACCOUNT_CLOSED` ends the session instead (lib/session-ended.ts, hooks/use-session-ended.ts);
 * `DEVICE_REMOVED` signs this browser out when it names it, else re-reads the device list; `SIGNED_OUT`
 * likewise, keeping this browser's device key
 * (lib/device-removed.ts). `ACCOUNT_RESTRICTED` (suspended or banned) signs out keeping the keys and shows
 * the restricted screen (lib/account-restricted.ts, hooks/use-session-ended.ts).
 *
 * A conversation Chat says was erased (CONVERSATION_ERASED from getMessages, a match subscription or
 * the peer registry; lib/chat-refusals.ts) is handled exactly like a `HOOK_ENDED` this device missed:
 * it is dropped from the hooks at once (and from any later State read this session), its unread badge
 * is cleared, and the HOOK_ENDED effects run once. One the other member is deleting
 * (CONVERSATION_ENDED) is marked read-only.
 */
export function useAppNotifications(
  userId: string | undefined,
  refetchProfile: () => unknown,
  onActionableDestination?: (event: {
    message: string;
    destination: AppNotificationDestination;
  }) => void,
  onReview?: (removed: boolean) => void,
  onControlsChanged?: () => void,
) {
  const { showToast } = useOptionalToast();
  const bumpRequests = useAppStore((s) => s.bumpRequests);
  const refetchProfileRef = useRef(refetchProfile);
  refetchProfileRef.current = refetchProfile;
  const onActionableRef = useRef(onActionableDestination);
  onActionableRef.current = onActionableDestination;
  const controls = useRef(onControlsChanged);
  controls.current = onControlsChanged;
  const review = useRef(onReview);
  review.current = onReview;
  const dedupRef = useRef(new NotificationDedupStore());

  useEffect(() => {
    if (!userId) return;
    const apply = (effect: NotificationEffect, matchId: string | undefined) => {
      if (effect.refreshControls) controls.current?.();
      if (effect.refreshState) void refreshUserStateInStore();
      if (effect.refreshRequests) bumpRequests();
      if (effect.refreshArchives) void refreshArchives();
      if (effect.refreshLikes && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('onehook:likes-updated'));
      }
      if (effect.noteChatActivity) noteChatActivity(matchId);
      if (effect.refreshProfile) void refetchProfileRef.current();
      if (effect.toast) showToast(effect.toast.message, effect.toast.type);
      if (effect.destination && effect.destination.kind !== 'none' && effect.toast?.message) {
        onActionableRef.current?.({
          message: effect.toast.message,
          destination: effect.destination,
        });
      }
    };
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = NotificationsApi.subscribe(userId, (n) => {
        if (n.id) {
          if (dedupRef.current.hasSeen(n.id)) return;
          dedupRef.current.markSeen(n.id);
        }
        if (n.kind === 'PROFILE_CONTENT_REMOVED' || n.kind === 'PROFILE_REVIEW_CHANGED') {
          if (n.userId === userId) review.current?.(n.kind === 'PROFILE_CONTENT_REMOVED');
          return;
        }
        const effect = notificationEffect(n);
        if (effect.endSession) {
          // Only for the signed-in member's own account (the subscription is already scoped to it).
          if (!n.userId || n.userId === userId) requestSessionEnd(effect.endSession);
          return;
        }
        if (effect.deviceRemoved) {
          if (!n.userId || n.userId === userId) {
            void applyDeviceRemoved(userId, effect.deviceRemoved.deviceId).catch((err) =>
              console.warn('Could not apply a removed device:', err)
            );
          }
          return;
        }
        if (effect.accountRestricted) {
          if (!n.userId || n.userId === userId) reportAccountRestricted(effect.accountRestricted);
          return;
        }
        if (effect.deviceSignedOut) {
          if (!n.userId || n.userId === userId) {
            void applyDeviceSignedOut(userId, effect.deviceSignedOut.deviceId).catch((err) =>
              console.warn('Could not apply a signed-out device:', err)
            );
          }
          return;
        }
        apply(effect, n.matchId ?? undefined);
      });
    } catch (err) {
      // Live notifications are a convenience; the app re-reads state on its own when it matters.
      console.warn('Notifications unavailable:', err);
    }
    const offClosed = onConversationClosed((matchId, reason) => {
      const store = useAppStore.getState();
      if (reason === 'ENDED') {
        store.markConversationEnded(matchId);
        return;
      }
      if (!store.markConversationErased(matchId)) return;
      clearChatActivity(matchId);
      apply(
        notificationEffect({ id: '', userId, kind: 'HOOK_ENDED', title: '', body: '', matchId, createdAt: Date.now() }),
        matchId
      );
    });
    return () => {
      unsubscribe?.();
      offClosed();
    };
  }, [userId, bumpRequests, showToast]);

  // Back in front after a while: re-read what could have changed while no notification reached this tab
  // (a hook ended, a member left OneHook, a request was withdrawn). The subscription only covers an open,
  // connected tab.
  useEffect(() => {
    if (!userId || typeof document === 'undefined') return;
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt >= REFRESH_AFTER_HIDDEN_MS) {
        void refreshUserStateInStore();
        bumpRequests();
        void refreshArchives();
        window.dispatchEvent(new CustomEvent('onehook:likes-updated'));
      }
      hiddenAt = 0;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [userId, bumpRequests]);
}

/**
 * `ACCOUNT_CLOSED` and `ACCOUNT_RESTRICTED` only, for signed-in screens outside the app shell (the
 * onboarding wizard): the member's account is being deleted from another device, or was suspended or
 * banned, so the session ends exactly as in the app (use-session-ended.ts must be mounted alongside).
 * Every other notification is ignored there.
 */
export function useAccountClosedNotifications(userId: string | undefined) {
  useEffect(() => {
    if (!userId) return;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = NotificationsApi.subscribe(userId, (n) => {
        const effect = notificationEffect(n);
        if (n.userId && n.userId !== userId) return;
        if (effect.endSession) requestSessionEnd(effect.endSession);
        else if (effect.accountRestricted) reportAccountRestricted(effect.accountRestricted);
      });
    } catch (err) {
      console.warn('Notifications unavailable:', err);
    }
    return () => unsubscribe?.();
  }, [userId]);
}

/** How long the tab must have been hidden before coming back re-reads state (a quick switch does not). */
export const REFRESH_AFTER_HIDDEN_MS = 30_000;
