import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../store/app-store';
import { viewPasses } from '../lib/view-pass';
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

export type PhotoSize = 'AVATAR' | 'THUMBNAIL' | 'DISCOVERY' | 'FULL' | 'SOURCE';
type Photo = {
  url: string;
  actual?: string;
  blob?: Blob;
  expires: number;
  discovery?: { url: string; until: number };
};
const photos = new Map<string, Photo>();
const loadingPhotos = new Map<string, Promise<Photo>>();
const scope = () => mediaScope() + '|' + (useAppStore.getState().userState?.subscriptionTier ?? '');
let generation = 0;
useAppStore.subscribe((state, prev) => {
  if (state.currentUser?.id !== prev.currentUser?.id || state.userState?.subscriptionTier !== prev.userState?.subscriptionTier) {
    generation++;
    photos.clear();
    loadingPhotos.clear();
  }
});

// Keep a small, short-lived memory cache. Never store a peer's bytes in persistent storage.
// Full-screen opens always renew the entitlement. Owner edits keep the original preview path.
function loadPublished(key: string, size: PhotoSize, signal?: AbortSignal): Promise<Photo> {
  const viewer = scope();
  const pass = viewPasses.revision;
  const cacheKey = (variant: PhotoSize) => [viewer, pass, variant, key].join('|');
  const token = cacheKey(size);
  const now = Date.now();
  const saved = photos.get(token);
  if (saved && saved.expires > now) return Promise.resolve(saved);
  const pending = loadingPhotos.get(token);
  if (pending && !signal) return pending;
  const epoch = generation;
  const ensureActive = () => {
    if (epoch !== generation || signal?.aborted) throw Error('Photo no longer requested');
  };
  const load = (async () => {
    // Only an authorized avatar for this exact viewer, pass revision and media key can
    // supply the short-lived companion. Full screen always renews the entitlement.
    const avatar = size === 'DISCOVERY' ? photos.get(cacheKey('AVATAR')) : undefined;
    const paired = avatar?.discovery;
    if (avatar) delete avatar.discovery;

    async function download(photo: Photo) {
      const response = await fetch(photo.url, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal });
      if (!response.ok) throw Error('Photo unavailable');
      photo.blob = await response.blob();
      ensureActive();
      if (paired && pass !== viewPasses.revision) throw Error('Photo access changed');
      for (const [id, entry] of photos) if (entry.expires <= now) photos.delete(id);
      if (photos.size >= 32) photos.delete(photos.keys().next().value!);
      photos.set(token, photo);
      return photo;
    }

    if (avatar && paired && paired.until > now && avatar.expires > now) {
      try {
        return await download({ url: paired.url, actual: size, expires: avatar.expires });
      } catch {
        // The worker may still be preparing DISCOVERY, or the crop may have changed.
        ensureActive();
        if (pass !== viewPasses.revision) throw Error('Photo access changed');
      }
    }
    const result = await ProfileApi.getDownloadUrl(key, size);
    ensureActive();
    const expires = now + Math.max(0, Math.min(60, result.expiresInSeconds - 30)) * 1000;
    const photo: Photo = { url: result.downloadUrl, actual: result.photoSize, expires };
    if (size === 'SOURCE' || size === 'FULL' || result.photoSize !== size) return photo;
    if (size === 'AVATAR' && result.discoveryUrl && pass === viewPasses.revision) {
      // The server grants 30 seconds. Leave room for transit and clock differences.
      photo.discovery = { url: result.discoveryUrl, until: Math.min(expires, now + 20_000) };
    }
    return download(photo);
  })();
  if (!signal) {
    loadingPhotos.set(token, load);
    const clear = () => { if (loadingPhotos.get(token) === load) loadingPhotos.delete(token); };
    void load.then(clear, clear);
  }
  return load;
}

/** Only look one card ahead on unmetered, fast connections. */
export function preloadPhoto(key?: string) {
  const connection = (navigator as Navigator & { connection?: {saveData?: boolean; effectiveType?: string; type?: string} }).connection;
  if (!key || !isMediaKey(key) || !connection || connection.saveData || connection.effectiveType !== '4g'
      || connection.type === 'cellular' || document.hidden) return;
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    void loadPublished(key, 'DISCOVERY', controller.signal).catch(() => {});
  }, 750);
  return () => { clearTimeout(timer); controller.abort(); };
}

export function usePhoto(src: string | undefined | null, size: PhotoSize, lazy = false) {
  const viewer = useAppStore(s => s.currentUser?.id);
  const tier = useAppStore(s => s.userState?.subscriptionTier);
  const peer = isMediaKey(src) && src.startsWith('media/') && src.split('/')[1] !== viewer;
  const local = useMediaSrc(peer ? undefined : src);
  const token = [viewer, tier, size, src].join('|');
  const [element, observe] = useState<HTMLImageElement | null>(null);
  const [visible, setVisible] = useState('');
  const [loaded, setLoaded] = useState<{ token: string; url: string; actual?: string }>();
  const watch = lazy && typeof IntersectionObserver !== 'undefined';
  useEffect(() => {
    if (!watch || !element || !peer) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(token); observer.disconnect(); }
    }, { rootMargin: '240px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [watch, element, peer, token]);
  const active = !watch || visible === token;
  useEffect(() => {
    if (!peer || !src || !active) return;
    let cancelled = false;
    let url: string | undefined;
    void loadPublished(src, size).then(result => {
      if (cancelled) return;
      if (result.blob) url = URL.createObjectURL(result.blob);
      setLoaded({ token, url: url ?? result.url, actual: result.actual });
    }).catch(() => { if (!cancelled) setLoaded(undefined); });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [token, peer, src, size, active]);
  const ref = useCallback((el: HTMLImageElement | null) => { if (watch) observe(el); }, [watch]);
  const latest = loaded?.token === token ? loaded : undefined;
  return { observe: ref, url: peer ? latest?.url ?? FALLBACK_PROFILE_IMAGE : local, actual: latest?.actual };
}

// A voice prompt must never receive the image placeholder while its URL is resolving.
export function useVoiceSource(key: string, local?: string) {
  const viewer = mediaScope();
  const [loaded, setLoaded] = useState<{ key: string; viewer: string; url?: string }>();
  const [bad, setBad] = useState<string>();
  useEffect(() => {
    setBad(undefined);
    setLoaded(undefined);
    if (local || !isMediaKey(key)) return;
    const controller = new AbortController();
    let object: string | undefined;
    void (async () => {
      const url = await resolveMediaUrl(key);
      if (controller.signal.aborted || mediaScope() !== viewer) return;
      if (url.startsWith('data:') || url.startsWith('blob:')) {
        setLoaded({ key, viewer, url: url.replace(/^data:audio\/(?:x-)?m4a/i, 'data:audio/mp4') });
        return;
      }
      let bytes = await ProfileApi.downloadMedia(key, url, controller.signal);
      if (!bytes.size || bytes.size > 8 * 1024 * 1024) throw new Error('Invalid voice note');
      if ((await bytes.slice(4, 8).text()) === 'ftyp') bytes = bytes.slice(0, bytes.size, 'audio/mp4');
      if (controller.signal.aborted || mediaScope() !== viewer) return;
      object = URL.createObjectURL(bytes);
      setLoaded({ key, viewer, url: object });
    })().catch(() => {
      if (!controller.signal.aborted) setLoaded({ key, viewer });
    });
    return () => {
      controller.abort();
      if (object) URL.revokeObjectURL(object);
    };
  }, [key, local, viewer]);
  const current = loaded?.key === key && loaded.viewer === viewer;
  const src = local || (isMediaKey(key) ? (current ? loaded.url : undefined) : key || undefined);
  const failed = Boolean((current && !src) || (src && bad === src));
  return { src, failed, onError: () => setBad(src) };
}
