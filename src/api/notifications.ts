import { delivery } from './delivery';
import { appSyncClient, graphql } from './chat';
import { reportIfAccountRestricted } from '../lib/account-restricted';

/**
 * In-app notifications for the signed-in member (AppSync `onNotification(userId)`; schema.graphql).
 *
 * The backend publishes these (IAM-only mutation); clients only listen, and the subscription resolver
 * requires `userId` to be the caller's own subject. Bodies are server-authored copy and never message
 * content.
 */
export type NotificationKind =
  | 'MUTUAL_MATCH'
  | 'COMMITMENT_CHANGED'
  | 'PROFILE_LIKED'
  | 'CONVERSATION_COOLING'
  | 'MISSED_CALL'
  | 'CONVERSATION_SUSPENDED'
  | 'CONVERSATION_RESUMED'
  | 'HOOK_REQUESTED'
  | 'MATCHING_DRAFT_EXPIRING'
  | 'PROFILE_CONTENT_REMOVED'
  | 'PROFILE_REVIEW_CHANGED'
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
  | 'SIGNED_OUT'
  /** The member's account was suspended or banned (`state`, `until`): every session signs out, keeping its keys. */
  | 'ACCOUNT_RESTRICTED';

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
  /** ACCOUNT_RESTRICTED: `SUSPENDED` or `BANNED`. Absent when an older AppSync schema made us subscribe without it. */
  state?: string | null;
  /** ACCOUNT_RESTRICTED for a suspension: when it ends, epoch ms. */
  until?: number | null;
  createdAt: number;
}

const ON_NOTIFICATION = /* GraphQL */ `
  subscription OnNotification($userId: ID!) {
    onNotification(userId: $userId) { wake }
  }
`;

function errorText(err: unknown): string {
  try {
    return `${(err as { message?: unknown } | null)?.message ?? ''} ${JSON.stringify(err) ?? ''}`;
  } catch {
    return String(err);
  }
}

/** AppSync rejected the selection because the Notification type lacks `state` or `until`. */
export function isMissingRestrictionFieldError(err: unknown): boolean {
  const text = errorText(err);
  return /'(state|until)'|onNotification\/(state|until)/.test(text) && /FieldUndefined|Validation|undefined|unknown field/i.test(text);
}

/**
 * AppSync rejects the whole subscription when it selects a field its schema lacks ("Validation error
 * of type FieldUndefined: Field 'deviceId' in type 'Notification' is undefined").
 */
export function isMissingDeviceIdFieldError(err: unknown): boolean {
  const text = errorText(err);
  return /deviceId/.test(text) && /FieldUndefined|Validation|undefined|unknown field/i.test(text);
}

type NotificationSubscription = { unsubscribe: () => void };

function subscribeWith(
  query: string,
  userId: string,
  onNotification: (n: AppNotification) => void,
  onError: (err: unknown) => void
): NotificationSubscription {
  const listener = delivery('onNotification', {userId}, graphql, onNotification, onError);
  const stream = (
    appSyncClient().graphql({ query, variables: { userId } }) as unknown as {
      subscribe: (o: {
        next: (v: { data?: { onNotification?: AppNotification } }) => void;
        error: (e: unknown) => void;
      }) => NotificationSubscription;
    }
  ).subscribe({
    next: ({ data }) => {
      listener.next(data?.onNotification);
    },
    error: onError,
  });
  return { unsubscribe() { listener.close(); stream.unsubscribe(); } };
}

export type ProfileNotice = Pick<AppNotification, 'id' | 'userId' | 'body'>;

export const NotificationsApi = {
  async profileNotices(): Promise<ProfileNotice[]> {
    const data = await graphql<{ getProfileNotices: ProfileNotice[] }>(
      'query GetProfileNotices { getProfileNotices { id userId body } }', {}
    );
    return data.getProfileNotices;
  },
  async acknowledgeProfileNotice(id: string) {
    await graphql('mutation AcknowledgeProfileNotice($id: ID!) { acknowledgeProfileNotice(id: $id) }', { id });
  },
  /** Subscribes to the member's notifications. Returns an unsubscribe function. */
  subscribe: (userId: string, onNotification: (n: AppNotification) => void): (() => void) => {
    const logError = (err: unknown) => {
      // Suspended or banned while signed in: the app signs out (lib/account-restricted.ts).
      if (reportIfAccountRestricted(err)) return;
      console.error('[notifications] onNotification subscription error', err);
    };
    const sub = subscribeWith(ON_NOTIFICATION, userId, onNotification, logError);
    return () => sub.unsubscribe();
  },
};
