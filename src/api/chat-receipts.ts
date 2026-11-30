import { ChatMessagingApi } from './chat';
import { ReceiptSender } from '../lib/chat-receipts';

/**
 * The app's one receipt sender, shared by every surface that sees a partner message (the open
 * conversation and the app-wide delivery watcher), so each receipt goes once per message.
 */
export const chatReceipts = new ReceiptSender({
  markAsDelivered: (matchId, timestamp, messageId, userId) =>
    ChatMessagingApi.markAsDelivered(matchId, timestamp, messageId, userId),
  markAsRead: (matchId, timestamp, messageId, userId) =>
    ChatMessagingApi.markAsRead(matchId, timestamp, messageId, userId),
});
