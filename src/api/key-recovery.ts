import { graphRequest } from '../lib/request-recovery';
import type {
  KeyRecoverySession as GeneratedKeyRecoverySession,
  KeyRecoveryStatus as GeneratedKeyRecoveryStatus,
} from 'onehook-api-client/graphql';
import { appSyncClient, subscribeToField } from './chat';
import { hasGraphQLErrors, toGraphQLError } from './graphql-error';
import { reportingRestriction } from '../lib/account-restricted';

/**
 * History-key recovery transport (AppSync GraphQL).
 *
 * This is the ROUTING layer for the flow documented in lib/key-recovery.ts: it carries session state
 * between two of the same user's devices and nothing else. What crosses this boundary is a single-use
 * public key, a random challenge, two device ids and a status. The sealed key bundle never does — it
 * is displayed as a QR code on one device and read by the other's camera.
 *
 * Types are the backend's generated GraphQL types (onehook-api-client/graphql), with the status enum
 * re-expressed as its string values so code keeps writing 'PENDING'.
 */

export type KeyRecoveryStatus = `${GeneratedKeyRecoveryStatus}`;

/**
 * A recovery session. `targetEphemeralPublicKey` is the base64 SPKI P-256 key the new device minted for
 * this session only; `challenge` the base64 32-byte transfer HKDF salt; times are epoch milliseconds.
 */
export interface KeyRecoverySession extends Omit<GeneratedKeyRecoverySession, 'status'> {
  status: KeyRecoveryStatus;
}

const SESSION_FIELDS = `
  userId
  sessionId
  sourceDeviceId
  targetDeviceId
  targetEphemeralPublicKey
  challenge
  status
  createdAt
  expiresAt
`;

const REQUEST_KEY_RECOVERY = /* GraphQL */ `
  mutation RequestKeyRecovery(
    $sourceDeviceId: ID!
    $targetDeviceId: ID!
    $targetEphemeralPublicKey: String!
    $challenge: String!
  ) {
    requestKeyRecovery(
      sourceDeviceId: $sourceDeviceId
      targetDeviceId: $targetDeviceId
      targetEphemeralPublicKey: $targetEphemeralPublicKey
      challenge: $challenge
    ) {${SESSION_FIELDS}}
  }
`;

const UPDATE_KEY_RECOVERY = /* GraphQL */ `
  mutation UpdateKeyRecovery(
    $sourceDeviceId: ID!
    $targetDeviceId: ID!
    $sessionId: ID!
    $status: KeyRecoveryStatus!
  ) {
    updateKeyRecovery(
      sourceDeviceId: $sourceDeviceId
      targetDeviceId: $targetDeviceId
      sessionId: $sessionId
      status: $status
    ) {${SESSION_FIELDS}}
  }
`;

const GET_KEY_RECOVERY_REQUESTS = /* GraphQL */ `
  query GetKeyRecoveryRequests($sourceDeviceId: ID!) {
    getKeyRecoveryRequests(sourceDeviceId: $sourceDeviceId) {${SESSION_FIELDS}}
  }
`;

const GET_KEY_RECOVERY_SESSION = /* GraphQL */ `
  query GetKeyRecoverySession($sourceDeviceId: ID!, $targetDeviceId: ID!) {
    getKeyRecoverySession(sourceDeviceId: $sourceDeviceId, targetDeviceId: $targetDeviceId) {${SESSION_FIELDS}}
  }
`;

const ON_KEY_RECOVERY_REQUESTED = /* GraphQL */ `
  subscription OnKeyRecoveryRequested($userId: ID!, $sourceDeviceId: ID!) {
    onKeyRecoveryRequested(userId: $userId, sourceDeviceId: $sourceDeviceId) {${SESSION_FIELDS}}
  }
`;

const ON_KEY_RECOVERY_UPDATED = /* GraphQL */ `
  subscription OnKeyRecoveryUpdated($userId: ID!, $targetDeviceId: ID!) {
    onKeyRecoveryUpdated(userId: $userId, targetDeviceId: $targetDeviceId) {${SESSION_FIELDS}}
  }
`;

async function graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  let res: unknown;
  try {
    res = await graphRequest(query, async () => appSyncClient().graphql({ query, variables }));
  } catch (raw) {
    // Without this the resolver's precise reason (for instance "That device is not registered on your
    // account.") is lost, because Amplify rejects with a plain object rather than an Error and the UI
    // falls back to a generic "could not reach your other device".
    throw reportingRestriction(toGraphQLError(raw, 'The recovery service could not be reached.'));
  }
  if (hasGraphQLErrors(res)) {
    throw reportingRestriction(toGraphQLError(res, 'The recovery service rejected the request.'));
  }
  return (res as { data: T }).data;
}

export const KeyRecoveryApi = {
  /**
   * Opens a session from the NEW device. Idempotent per device pair server-side: calling it again
   * before the previous session expires replaces that session rather than queueing a second one, so a
   * user who taps twice does not leave their other device with two prompts.
   */
  request: async (params: {
    sourceDeviceId: string;
    targetDeviceId: string;
    targetEphemeralPublicKey: string;
    challenge: string;
  }): Promise<KeyRecoverySession> => {
    const data = await graphql<{ requestKeyRecovery: KeyRecoverySession | null }>(
      REQUEST_KEY_RECOVERY,
      params
    );
    // A null payload with no `errors` array should not fall through: the caller's next check compares
    // the echoed challenge and would otherwise report a missing session as tampering.
    if (!data?.requestKeyRecovery) {
      throw new Error('The recovery service did not open a session. Please try again.');
    }
    return data.requestKeyRecovery;
  },

  /** Advances a session: DISPLAYING (source), COMPLETED (target), or DECLINED (either). */
  update: async (params: {
    sourceDeviceId: string;
    targetDeviceId: string;
    sessionId: string;
    status: Exclude<KeyRecoveryStatus, 'PENDING'>;
  }): Promise<KeyRecoverySession> => {
    const data = await graphql<{ updateKeyRecovery: KeyRecoverySession }>(
      UPDATE_KEY_RECOVERY,
      params
    );
    return data.updateKeyRecovery;
  },

  /** Cold-start read for the SOURCE device: requests aimed at it that are still live. */
  listRequests: async (sourceDeviceId: string): Promise<KeyRecoverySession[]> => {
    const data = await graphql<{ getKeyRecoveryRequests: (KeyRecoverySession | null)[] | null }>(
      GET_KEY_RECOVERY_REQUESTS,
      { sourceDeviceId }
    );
    return (data.getKeyRecoveryRequests ?? []).filter((s): s is KeyRecoverySession => s != null);
  },

  /** Cold-start read / fallback poll for the TARGET device. `null` once the session is dead. */
  getSession: async (
    sourceDeviceId: string,
    targetDeviceId: string
  ): Promise<KeyRecoverySession | null> => {
    const data = await graphql<{ getKeyRecoverySession: KeyRecoverySession | null }>(
      GET_KEY_RECOVERY_SESSION,
      { sourceDeviceId, targetDeviceId }
    );
    return data.getKeyRecoverySession ?? null;
  },

  /**
   * SOURCE device: incoming requests. Subscribing with this device's own id means AppSync delivers
   * only the requests the user actually pointed at this device.
   */
  subscribeToRequests: (
    userId: string,
    sourceDeviceId: string,
    onRequest: (session: KeyRecoverySession) => void
  ): (() => void) => {
    return subscribeToField(ON_KEY_RECOVERY_REQUESTED, { userId, sourceDeviceId }, 'onKeyRecoveryRequested', onRequest, 'recovery');
  },

  /** TARGET device: status changes on its own request (notably the moment the QR goes up). */
  subscribeToUpdates: (
    userId: string,
    targetDeviceId: string,
    onUpdate: (session: KeyRecoverySession) => void
  ): (() => void) => {
    return subscribeToField(ON_KEY_RECOVERY_UPDATED, { userId, targetDeviceId }, 'onKeyRecoveryUpdated', onUpdate, 'recovery');
  },
};
