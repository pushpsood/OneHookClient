import { useEffect, useState } from 'react';
import { ProfileApi } from '../api/profile';
import {
  FALLBACK_PROFILE_IMAGE,
  getOptimizedProfileImageSrc,
  getCachedMediaPreview,
  setCachedMediaPreview,
  mediaScope,
} from './profile-image';

/**
 * Resolves private `media/…` object keys into displayable URLs.
 *
 * The media bucket blocks all public access, so a raw S3 URL 403s. Instead we ask the backend for a
 * short-lived presigned GET URL (GET /profile/media/download-url) and cache it until shortly before expiry. Keys
 * that were just uploaded in this browser already have a local data-URL preview cached, so those
 * render instantly without a round-trip.
 */

/** In-flight de-duplication so N <img> tags for the same key trigger a single request. */
const inflight = new Map<string, Promise<string>>();

/**
 * Prefixes of private S3 object keys the backend will presign for us.
 *
 * `pending/` is where every upload is signed: the backend copies a claimed upload into `media/` when
 * the profile is saved, so a freshly uploaded key is `pending/…` until then and `media/…` afterwards.
 * Both must resolve, or a just-uploaded photo renders as a broken URL.
 */
const PRIVATE_KEY_PREFIXES = ['media/', 'pending/'] as const;

/** True when `src` is a private S3 media object key that must be resolved via a presigned URL. */
export function isMediaKey(src?: string | null): src is string {
  return !!src && PRIVATE_KEY_PREFIXES.some((prefix) => src.startsWith(prefix));
}

/**
 * Resolves a media key to a usable URL: cached preview → presigned GET URL. The resolved URL is
 * written back into the shared media cache so subsequent synchronous reads (and other components)
 * reuse it.
 */
export async function resolveMediaUrl(key: string): Promise<string> {
  const cached = getCachedMediaPreview(key);
  if (cached) return cached;

  const viewer = mediaScope();
  const requestKey = viewer + '|' + key;
  const existing = inflight.get(requestKey);
  if (existing) return existing;

  const promise = ProfileApi.getDownloadUrl(key)
    .then(({ downloadUrl, expiresInSeconds }) => {
      if (mediaScope() !== viewer) throw new Error('Account changed while resolving media');
      setCachedMediaPreview(key, downloadUrl, expiresInSeconds, viewer);
      inflight.delete(requestKey);
      return downloadUrl;
    })
    .catch((err) => {
      inflight.delete(requestKey);
      throw err;
    });

  inflight.set(requestKey, promise);
  return promise;
}

/**
 * React hook that returns a renderable src for a profile image/audio value.
 *
 * - `data:`/`blob:`/remote URLs are returned immediately (via {@link getOptimizedProfileImageSrc}).
 * - `media/…` keys resolve asynchronously to a presigned URL; the hook returns a fallback while the
 *   request is in flight and re-renders once resolved.
 */
export function useMediaSrc(src?: string | null): string {
  const [resolved, setResolved] = useState<{ key: string; viewer: string; url: string }>();
  const viewer = mediaScope();
  const key = isMediaKey(src) ? src : undefined;
  useEffect(() => {
    if (!key) return;
    let active = true;
    resolveMediaUrl(key)
      .then((url) => {
        if (active) setResolved({ key, viewer, url });
      })
      .catch(() => {
        if (active) setResolved(undefined);
      });
    return () => {
      active = false;
    };
  }, [key, viewer]);

  if (!key) return getOptimizedProfileImageSrc(src);
  // Effects run after paint. A changed key must never render the previous member’s photo.
  if (resolved?.key === key && resolved.viewer === viewer) return resolved.url;
  return getCachedMediaPreview(key) ?? FALLBACK_PROFILE_IMAGE;
}
