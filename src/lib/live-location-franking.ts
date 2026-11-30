/**
 * Franked live-location updates (OneHookBackend/docs/message-franking.md §6a,
 * docs/chat-location-contact.md "Franking").
 *
 * A live share's later positions are not messages: each is a sealed `live_location_update` published
 * with `publishLiveLocation`, and the backend keeps only the latest one per share. Each carries a
 * commitment computed exactly like a message's (message-franking.ts) from the update's own wire-v2
 * content key, the `matchId`, the PUBLISHER's user id and the update's exact plaintext bytes (frame
 * byte `0x03` included).
 *
 * A receiving device verifies every update like a message (`openInboundMessage` with the row's `userId`
 * and `commitment`) and keeps, per share, the latest VERIFIED update's exact bytes and franking key
 * (`LiveSessionState.certified`, lib/live-location.ts). While the share is running, a proof for its
 * `live_location` message carries that update as `liveUpdate`, so Chat certifies the newest position
 * (`[Live location] <lat>,<lon>` of the update, `positionAt` = the update's own `at`). Otherwise, or when
 * Chat answers `PROOF_INVALID` with `reason: LIVE_UPDATE`, the start point is certified
 * (message-certify.ts retries that proof once without `liveUpdate`).
 *
 * Pure: no React, no network.
 */
import { decodeStructuredFrame, parseLiveLocationUpdate } from './chat-structured';
import type { FrankingMaterial } from './message-franking';

/** The latest verified update of a share: the position Chat can certify, and its proof material. */
export interface CertifiableLiveUpdate {
  sessionId: string;
  /** The update's position, as the decoder rounds it (the contract's 6 decimals). */
  lat: number;
  lon: number;
  /** The update payload's own `at` (epoch ms): what Chat certifies as `positionAt`. */
  at: number;
  /** The update's exact plaintext bytes and franking key. */
  franking: FrankingMaterial;
}

/**
 * The latest verified update this device holds for a RUNNING share, by the share's `sessionId` and
 * whether its owner (the sender of the `live_location` message) is the signed-in member.
 */
export type LiveUpdateLookup = (sessionId: string, senderIsMe: boolean) => CertifiableLiveUpdate | undefined;

/**
 * The certifiable update in verified franking material, or null when the bytes are not a version-1
 * `live_location_update` of `sessionId` with valid coordinates and a positive integer `at` (what Chat
 * requires before it certifies one). The bytes are decoded only to read the position; the material is
 * kept as it is.
 */
export function certifiableLiveUpdate(franking: FrankingMaterial, sessionId: string): CertifiableLiveUpdate | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(franking.plaintext);
  } catch {
    return null;
  }
  const update = parseLiveLocationUpdate(text, sessionId);
  if (!update || !Number.isInteger(update.at) || update.at <= 0) return null;
  return { sessionId, lat: update.lat, lon: update.lon, at: update.at, franking };
}

/** The `sessionId` of the share a `live_location` message starts, or null for every other message. */
export function liveLocationSessionId(plaintext: string): string | null {
  const content = decodeStructuredFrame(plaintext);
  return content?.type === 'live_location' ? content.sessionId : null;
}

/** The update to certify a decrypted message with: only for a `live_location` message, when one is held. */
export function liveUpdateForMessage(
  plaintext: string,
  senderIsMe: boolean,
  lookup: LiveUpdateLookup | undefined
): CertifiableLiveUpdate | undefined {
  if (!lookup) return undefined;
  const sessionId = liveLocationSessionId(plaintext);
  return sessionId ? lookup(sessionId, senderIsMe) : undefined;
}
