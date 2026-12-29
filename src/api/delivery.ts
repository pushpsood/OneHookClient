const channels: Record<string, string> = {
  onMessageStatusUpdate: 'MessageReceipt',
  onMessageDeleted: 'DeletedMessage',
  onMessageReaction: 'MessageReaction',
  onTypingIndicator: 'TypingIndicator',
  onPresenceUpdate: 'PresenceUpdate',
  onScreenshotTaken: 'ScreenshotEvent',
  onLiveLocation: 'LiveLocationUpdate',
  onKeyRecoveryRequested: 'KeyRecoverySession',
  onKeyRecoveryUpdated: 'KeyRecoverySession',
  onNotification: 'Notification',
  onCallEvent: 'CallEvent'
};

type Query = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;

// Serialize fetches per subscription. An unsubscribe also invalidates a pending response.
export function delivery<T>(field: string, variables: Record<string, unknown>, query: Query,
                            accept: (value: T) => void, fail: (error: unknown) => void) {
  let active = true;
  let pending = Promise.resolve();
  const kind = channels[field];
  return {
    close() { active = false; },
    next(hint: unknown) {
      if (!active || !hint || typeof hint !== 'object') return;
      if (field === 'onNewMessage') { accept(hint as T); return; }
      const wake = (hint as { wake?: unknown }).wake;
      if (Object.keys(hint).length !== 1 || !kind || typeof wake !== 'string' || !wake) return;
      pending = pending.then(async () => {
        if (!active) return;
        const matchId = variables.matchId;
        const raw = matchId
          ? (await query<{ openMatchDelivery: string }>(
              'query Open($matchId: ID!, $kind: String!, $wake: String!) { openMatchDelivery(matchId: $matchId, kind: $kind, wake: $wake) }',
              { matchId, kind, wake })).openMatchDelivery
          : (await query<{ openAccountDelivery: string }>(
              'query Open($device: String, $kind: String!, $wake: String!) { openAccountDelivery(deviceId: $device, kind: $kind, wake: $wake) }',
              { device: variables.sourceDeviceId ?? variables.targetDeviceId ?? null, kind, wake })).openAccountDelivery;
        const value = JSON.parse(raw);
        if (active && value && typeof value === 'object') accept(value);
      }).catch(error => { if (active) fail(error); });
    },
  };
}
