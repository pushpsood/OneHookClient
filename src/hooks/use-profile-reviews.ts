import { useCallback, useEffect, useRef, useState } from 'react';
import { NotificationsApi, type ProfileNotice } from '../api/notifications';
import { ProfileApi } from '../api/profile';
import { ownerModeration, toUserProfile } from '../lib/profile-model';
import { useAppStore } from '../store/app-store';
import type { UserProfile } from '../types';

export function pendingNotices(items: ProfileNotice[], userId: string, acknowledging: Set<string>) {
  const seen = new Set(acknowledging);
  return items.filter(item => {
    if (item.userId !== userId || !item.body || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/** Profile refreshes must not unmount the editor or overwrite a more recent save. */
async function refresh(owner: string, isCurrent: () => boolean) {
  const original = useAppStore.getState().currentUser;
  if (original?.id !== owner) return;
  try {
    const fresh = toUserProfile(await ProfileApi.getMine());
    if (isCurrent() && fresh.id === owner && useAppStore.getState().currentUser === original) {
      useAppStore.getState().setCurrentUser(fresh);
    }
  } catch {
    // A failed read leaves the saved profile in place until the next foreground or review.
  }
}

export function useProfileReviews(user: UserProfile | null | undefined, visible: boolean) {
  const owner = user?.id;
  const [items, setItems] = useState<ProfileNotice[]>([]);
  const [revision, requestRead] = useState(0);
  const acknowledged = useRef(new Set<string>());
  useEffect(() => {
    acknowledged.current = new Set();
    setItems([]);
  }, [owner]);
  const pending = !!user && (ownerModeration(user) === 'PENDING_REVIEW' ||
    [user.chatModerationStatus, user.moderationStatus].some(status => status?.includes('PENDING')));

  const generation = useRef(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleRefresh = useCallback(() => {
    if (!owner) return;
    const token = ++generation.current;
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => void refresh(owner, () => generation.current === token), 300);
  }, [owner]);

  useEffect(() => () => {
    generation.current++;
    clearTimeout(refreshTimer.current);
  }, [owner]);

  const review = useCallback((removed: boolean) => {
    if (!owner) return;
    if (removed) requestRead(n => n + 1);
    scheduleRefresh();
  }, [owner, scheduleRefresh]);

  useEffect(() => {
    if (!owner) return;
    const resume = () => {
      if (document.visibilityState === 'hidden') return;
      requestRead(n => n + 1);
      if (pending && visible) scheduleRefresh();
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [owner, visible, pending, scheduleRefresh]);

  useEffect(() => {
    if (!owner) return;
    let active = true;
    // Read only on sign-in, foreground, reconnect and a removal signal. Coalesce close decisions.
    const timer = setTimeout(async () => {
      try {
        const notices = await NotificationsApi.profileNotices();
        if (active) setItems(pendingNotices(notices, owner, acknowledged.current));
      } catch {
        // Acknowledgement is explicit. A missed read will be recovered on the next foreground.
      }
    }, 350);
    return () => { active = false; clearTimeout(timer); };
  }, [owner, revision]);

  useEffect(() => {
    if (!pending || !visible || !owner) return;
    // The live subscription usually resolves the review. Only two fallback reads if missed.
    const timers = [5_000, 30_000].map(delay => setTimeout(() => {
      if (document.visibilityState !== 'hidden') scheduleRefresh();
    }, delay));
    return () => timers.forEach(clearTimeout);
  }, [pending, visible, owner, user?.lastEditedAt, scheduleRefresh]);

  const notices = items.filter(item => item.userId === owner);
  const acknowledge = () => {
    if (!owner || owner !== useAppStore.getState().currentUser?.id) return;
    const ids = new Set<string>(notices.map(item => item.id));
    setItems(existing => existing.filter(item => !ids.has(item.id)));
    for (const id of ids) {
      // A read started before this acknowledgement may finish after it.
      const seen = acknowledged.current;
      seen.add(id);
      void NotificationsApi.acknowledgeProfileNotice(id).catch(() => {
        // Leave failed writes available for the next foreground read.
        seen.delete(id);
      });
    }
  };
  return { notices, acknowledge, review };
}
