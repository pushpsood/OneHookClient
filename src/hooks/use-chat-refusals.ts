import { useEffect } from 'react';
import { onAppSyncConnectionRestored } from '../api/appsync-connection';
import { ChatApi } from '../api/chat';
import { handleChatDeviceRevoked } from '../lib/chat-encryption';
import { onChatDeviceRevoked, onChatSignedOut } from '../lib/chat-refusals';
import { requestSessionEnd } from '../lib/session-ended';
import { useAppStore } from '../store/app-store';

/**
 * Asks Chat about every conversation this browser still shows (the hooks in the store), so one that
 * was erased or ended while this device missed `HOOK_ENDED` is found: `GET /chat/registry/{peerId}`
 * answers 403 `CONVERSATION_ERASED` / `CONVERSATION_ENDED`, which api/chat.ts reports app-wide
 * (lib/chat-refusals.ts; applied in use-app-notifications.ts). Any other answer is ignored.
 */
export async function checkKeptConversations(): Promise<void> {
  const hooks = useAppStore.getState().userState?.hooks ?? [];
  await Promise.all(
    hooks.map((hook) => ChatApi.getPeerDevices(hook.peerId, hook.matchId).then(
      () => undefined,
      () => undefined
    ))
  );
}

/**
 * While signed in to the app shell:
 *  - a `DEVICE_REVOKED` from any Chat REST route is handled like a refused registration
 *    (chat-encryption.ts `handleChatDeviceRevoked`: signs out, or with `signOut: false` starts a new
 *    device without signing out);
 *  - a `SIGNED_OUT` refusal (REST 401 or AppSync `errorInfo.reason`) signs out, keeping the device key;
 *  - each time the AppSync connection comes back after a disruption, every kept conversation is
 *    checked ({@link checkKeptConversations}).
 */
export function useChatRefusals(userId: string | undefined): void {
  useEffect(() => {
    if (!userId) return;
    const offRevoked = onChatDeviceRevoked((err) => {
      void handleChatDeviceRevoked(userId, err).catch((e) => console.warn('Could not apply a removed device:', e));
    });
    // Signed out from another device: the full sign-out (keeps the device key), once (use-session-ended.ts).
    const offSignedOut = onChatSignedOut(() => requestSessionEnd('signed-out'));
    const offRestored = onAppSyncConnectionRestored(() => void checkKeptConversations());
    return () => {
      offRevoked();
      offSignedOut();
      offRestored();
    };
  }, [userId]);
}
