import { appSyncClient } from './chat';

/**
 * In-app notifications for the signed-in member (AppSync `onNotification(userId)`; schema.graphql).
 *
 * The backend publishes these (IAM-only mutation); clients only listen, and the subscription resolver
 * requires `userId` to be the caller's own subject. Bodies are server-authored copy and never message
 * content.
 */
export type NotificationKind =
  | 'MUTUAL_MATCH'
  | 'PROFILE_LIKED'
  | 'CONVERSATION_COOLING'
  | 'MISSED_CALL'
  | 'CONVERSATION_SUSPENDED'
  | 'CONVERSATION_RESUMED'
  | 'HOOK_REQUESTED'
  | 'MATCHING_DRAFT_EXPIRING'
  | 'UNARCHIVE_REQUESTED'
  | 'UNARCHIVE_ACCEPTED'
  | 'UNARCHIVE_DECLINED'
  | 'ARCHIVE_REMOVED'
  | 'DECISION_WINDOW_OPENED'
  /** The other member ended the hook or is deleting their account (never says which). */
  | 'HOOK_ENDED'
  /** The member's own account is being deleted (from any device): every session signs out. */
  | 'ACCOUNT_CLOSED'
  /** One of the member's devices was removed (`deviceId`); that device signs out at once. */
  | 'DEVICE_REMOVED'
  /** One of the member's devices was signed out from another one (`deviceId`); it signs out, keeping its keys. */
  | 'SIGNED_OUT';

export interface AppNotification {
  id: string;
  userId: string;
  kind: NotificationKind | string;
  title: string;
  body: string;
  matchId?: string | null;
  /**
   * DEVICE_REMOVED / SIGNED_OUT: the removed or signed-out device's chat device id. Nullable, and absent when an older AppSync
   * schema made us subscribe without it.
   */
  deviceId?: string | null;
  createdAt: number;
}

const ON_NOTIFICATION = /* GraphQL */ `
  subscription OnNotification($userId: ID!) {
    onNotification(userId: $userId) {
      id
      userId
      kind
      title
      body
      matchId
      deviceId
      createdAt
    }
  }
`;

/** The selection without `deviceId`, for an AppSync schema that does not have the field yet. */
const ON_NOTIFICATION_WITHOUT_DEVICE_ID = ON_NOTIFICATION.replace(/^\s*deviceId\n/m, '');

/**
 * AppSync rejects the whole subscription when it selects a field its schema lacks ("Validation error
 * of type FieldUndefined: Field 'deviceId' in type 'Notification' is undefined").
 */
export function isMissingDeviceIdFieldError(err: unknown): boolean {
  let text = '';
  try {
    text = `${(err as { message?: unknown } | null)?.message ?? ''} ${JSON.stringify(err) ?? ''}`;
  } catch {
    text = String(err);
  }
  return /deviceId/.test(text) && /FieldUndefined|Validation|undefined|unknown field/i.test(text);
}

type NotificationSubscription = { unsubscribe: () => void };

function subscribeWith(
  query: string,
  userId: string,
  onNotification: (n: AppNotification) => void,
  onError: (err: unknown) => void
): NotificationSubscription {
  return (
    appSyncClient().graphql({ query, variables: { userId } }) as unknown as {
      subscribe: (o: {
        next: (v: { data?: { onNotification?: AppNotification } }) => void;
        error: (e: unknown) => void;
      }) => NotificationSubscription;
    }
  ).subscribe({
    next: ({ data }) => {
      if (data?.onNotification) onNotification(data.onNotification);
    },
    error: onError,
  });
}

export const NotificationsApi = {
  /** Subscribes to the member's notifications. Returns an unsubscribe function. */
  subscribe: (userId: string, onNotification: (n: AppNotification) => void): (() => void) => {
    let closed = false;
    const logError = (err: unknown) => console.error('[notifications] onNotification subscription error', err);
    let sub: NotificationSubscription = subscribeWith(ON_NOTIFICATION, userId, onNotification, (err) => {
      // Deployed before the backend added `deviceId`: listen without it rather than not at all.
      if (!closed && isMissingDeviceIdFieldError(err)) {
        console.warn('[notifications] schema has no Notification.deviceId yet; subscribing without it');
        sub = subscribeWith(ON_NOTIFICATION_WITHOUT_DEVICE_ID, userId, onNotification, logError);
        return;
      }
      logError(err);
    });
    return () => {
      closed = true;
      sub.unsubscribe();
    };
  },
};
