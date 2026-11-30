import { useEffect, useMemo } from 'react';
import { ChatMessagingApi } from '../api/chat';
import { chatReceipts } from '../api/chat-receipts';

/**
 * Delivered receipts from anywhere in the app. While signed in, one `onNewMessage` subscription per
 * hook marks each partner message delivered the moment this device receives it, whichever screen is
 * open (the chat list, another conversation, Discover). Without it a message counted as delivered only
 * once its conversation was opened. Read receipts stay with the open conversation (ChatView).
 */
export function useDeliveryReceipts(userId: string | undefined, matchIds: readonly string[] | undefined): void {
  // A stable key, so a fresh State read with the same hooks does not resubscribe.
  const key = useMemo(() => [...new Set((matchIds ?? []).filter(Boolean))].sort().join(','), [matchIds]);

  useEffect(() => {
    if (!userId || !key) return;
    const unsubscribers = key.split(',').map((matchId) => {
      try {
        return ChatMessagingApi.subscribeToNewMessages(matchId, (m) => {
          if (m.senderId !== userId) chatReceipts.delivered(matchId, m, userId);
        });
      } catch (err) {
        // Best effort: the conversation still delivers when it is opened.
        console.warn('Delivery receipts unavailable for a hook:', err);
        return () => undefined;
      }
    });
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
  }, [userId, key]);
}
