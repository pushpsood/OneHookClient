import { useCallback, useContext, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { DialogHost } from './ModalDialog';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { ProfilePhoto, ProfileVideo } from './ProfileMedia';
import type { PhotoStats } from '../../api/analytics';
import { PhotoStatsBadge } from '../profile/PhotoStatsBadge';
import { usePhoto } from '../../utils/media-url';
import { MediaImage } from './MediaImage';
import { trackMediaFullscreenOpen, UiElement, trackProps, type ViewableScreen } from '../../lib/analytics/analytics';
import { ICON_SECTION } from '../../lib/icon-tokens';

export interface PhotoLightboxProps {
  /** Photo values (private `media/…` keys or URLs), in display order. */
  photos: string[];
  /** Index shown first. */
  startIndex: number;
  onClose: () => void;
  /** Accessible name for the person whose photos these are. */
  ownerName: string;
  /** Per-photo crop transforms, keyed by photo value. */
  ownerStats?: Record<string, PhotoStats>;
  profileMedia?: { transforms?: Record<string, string>; videos: ReadonlySet<string> };
  styleFor?: (photo: string) => CSSProperties | undefined;
  /** Analytics context screen (e.g. Screen.DISCOVER); omit to not record full-screen opens (e.g. own profile). */
  trackContext?: ViewableScreen;
  viewedUserId?: string;
}

/**
 * Full-screen photo viewer. Accessible: a modal dialog with focus moved to Close and restored on
 * exit, Escape to close, ←/→ to navigate, labelled buttons, and an `aria-live` position.
 *
 * Every photo shown full screen records `media_fullscreen_open` (once per photo per opening); the
 * server counts each viewer once per photo and ignores the owner's own views.
 */
export function PhotoLightbox({ photos, startIndex, onClose, ownerName, styleFor, profileMedia, ownerStats, trackContext, viewedUserId }: PhotoLightboxProps) {
  const dialog = useContext(DialogHost);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [index, setIndex] = useState(() => Math.min(Math.max(startIndex, 0), Math.max(photos.length - 1, 0)));
  const closeRef = useRef<HTMLButtonElement>(null);
  const tracked = useRef(new Set<number>());
  const previousFocus = useRef<Element | null>(null);

  const go = useCallback((delta: number) => {
    setIndex((i) => (photos.length === 0 ? 0 : (i + delta + photos.length) % photos.length));
  }, [photos.length]);

  useEffect(() => {
    previousFocus.current = document.activeElement;
    closeRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
      (previousFocus.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Closing a photo must not also cancel its parent dialog.
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, onClose]);

  useEffect(() => {
    const photo = photos[index];
    if (!trackContext || !photo || tracked.current.has(index)) return;
    tracked.current.add(index);
    trackMediaFullscreenOpen(photo, { index, viewedUserId, context: trackContext });
  }, [index, photos, trackContext, viewedUserId]);

  const photo = photos[index];
  const full = usePhoto(profileMedia?.videos.has(photo) ? undefined : photo, 'SOURCE');
  if (photos.length === 0) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${ownerName}'s photos`}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95"
      onClick={onClose}
      data-track-exempt="backdrop: click-away that dismisses the viewer; the explicit close control (photo_viewer.close) is tracked."
      onTouchStart={event => {
        const first = event.touches[0];
        touch.current = event.touches.length === 1 ? { x: first.clientX, y: first.clientY } : null;
      }}
      onTouchEnd={event => {
        const start = touch.current;
        touch.current = null;
        if (!start || event.touches.length || (window.visualViewport?.scale ?? 1) > 1) return;
        const dx = event.changedTouches[0].clientX - start.x;
        const dy = event.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) > Math.max(48, 1.5 * Math.abs(dy))) go(dx < 0 ? 1 : -1);
      }}
      data-testid="photo-lightbox"
    >
      <button
        ref={closeRef}
        type="button"
        onClick={onClose}
        aria-label="Close full-screen photo"
        {...trackProps(UiElement.PHOTO_VIEWER_CLOSE)}
        className="absolute z-10 top-[max(1rem,env(safe-area-inset-top))] right-[max(1rem,env(safe-area-inset-right))] min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
      >
        <X className={`${ICON_SECTION.nav.icon} stroke-[1.75]`} aria-hidden="true" />
      </button>

      {photos.length > 1 && (
        <>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); go(-1); }}
            aria-label="Previous photo"
            {...trackProps(UiElement.PHOTO_VIEWER_PREVIOUS)}
            className="absolute z-10 left-[max(1rem,env(safe-area-inset-left))] min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            <ChevronLeft className={`${ICON_SECTION.nav.icon} stroke-[1.75]`} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); go(1); }}
            aria-label="Next photo"
            {...trackProps(UiElement.PHOTO_VIEWER_NEXT)}
            className="absolute z-10 right-[max(1rem,env(safe-area-inset-right))] min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-full bg-white/10 text-white hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
          >
            <ChevronRight className={`${ICON_SECTION.nav.icon} stroke-[1.75]`} aria-hidden="true" />
          </button>
        </>
      )}

      {profileMedia?.videos.has(photo) ? (
        <ProfileVideo key={photo} src={photo} label={ownerName + ', video ' + (index + 1)} />
      ) : profileMedia ? (
        <div className="w-[min(100vw,75dvh)]" onClick={e => e.stopPropagation()}
          data-track-exempt="backdrop: prevent a tap on the photo from dismissing the viewer">
          <ProfilePhoto key={photo} src={full.url} alt={ownerName + ', photo ' + (index + 1) + ' of ' + photos.length}
            transform={profileMedia.transforms?.[photo]} eager />
        </div>
      ) : (
        <MediaImage key={photo} src={full.url} alt={ownerName + ', photo ' + (index + 1) + ' of ' + photos.length}
          style={styleFor?.(photo)} onClick={e => e.stopPropagation()}
          className="max-h-[92dvh] max-w-[92vw] object-contain select-none" />
      )}
      {ownerStats && <div className="absolute inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] pointer-events-none">
        <PhotoStatsBadge stats={ownerStats[photo]} />
      </div>}
      <p aria-live="polite" className="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 rounded-full bg-black/50 px-4 py-2.5 text-white text-sm">
        {index + 1} of {photos.length}
        {full.actual === 'SOURCE' && <span className="ml-2 text-xs">Full size · Infinity</span>}
        {full.actual === 'FULL' && <span className="ml-2 text-xs">Full size with Infinity</span>}
      </p>
    </div>,
    dialog?.current ?? document.body
  );
}

/** Small hook: `open(i)` shows the lightbox at photo i; render `{lightbox}` once. */
export function usePhotoLightbox(props: Omit<PhotoLightboxProps, 'startIndex' | 'onClose'>) {
  const [start, setStart] = useState<number | null>(null);
  const lightbox =
    start === null ? null : <PhotoLightbox {...props} startIndex={start} onClose={() => setStart(null)} />;
  return { open: (i: number) => setStart(i), lightbox };
}
