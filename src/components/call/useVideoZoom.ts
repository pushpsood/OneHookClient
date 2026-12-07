import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { UiElement, trackUi } from '../../lib/analytics/analytics';
import {
  ZOOM_FIT,
  ZOOM_STEP,
  isTapGesture,
  isZoomed,
  panZoom,
  zoomAround,
  type Point,
  type Size,
  type ZoomState,
} from '../../lib/call-video-layout';

/** Two taps / clicks this close in time (ms) and space (px) are a double-tap: back to fit. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP_PX = 30;
/** The click that ends a pan / pinch arrives right after it; one later than this is a new tap. */
const GESTURE_CLICK_MS = 600;
/** A wheel / key / trackpad zoom counts as ended after this long without another step. */
const ZOOM_SETTLE_MS = 250;

interface PointerInfo {
  x: number;
  y: number;
}

interface Gesture {
  /** Zoom when the gesture began. */
  start: ZoomState;
  /** Pinch: the distance and midpoint of the two fingers when it began. */
  startDistance?: number;
  startMid?: Point;
  /** Single-pointer press: where it went down, and the last point seen while panning. */
  downAt?: Point;
  last?: Point;
  moved: boolean;
  pinched: boolean;
}

/**
 * The viewer's zoom and pan on the main video (§1): pinch on touch, trackpad pinch / ctrl+wheel and
 * the +/- keys on desktop, 1x-4x, dragging moves the zoomed picture, double-tap / double-click goes
 * back to the fitted window. `call.video_zoom` reports `zoomed` once when a zoom gesture ends above
 * 1x and `reset` on a double-tap back to fit.
 *
 * Zoomed in, the picture uses the WHOLE call area: `viewport` is that area (the element behind
 * `gestureRef`, whose centre is the zoom origin) and `base` the picture's fitted window at 1x,
 * centred in it. Panning is clamped to the picture's edges within the viewport, and an axis on which
 * the zoomed picture is still smaller than the viewport stays centred. `resetKey` changing (the
 * video's shape, which feed is shown) returns to fit. Disabled: always fit, no listeners.
 */
export function useVideoZoom({
  enabled,
  gestureRef,
  base,
  viewport,
  resetKey,
}: {
  enabled: boolean;
  gestureRef: RefObject<HTMLElement | null>;
  base: Size;
  viewport: Size;
  resetKey: string;
}) {
  const [zoom, setZoomState] = useState<ZoomState>(ZOOM_FIT);
  const zoomRef = useRef(zoom);
  const sizeRef = useRef({ base, viewport });
  sizeRef.current = { base, viewport };
  const pointers = useRef(new Map<number, PointerInfo>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * When a press that was a pan / pinch ended, so ITS trailing click does not toggle the controls.
   * A touch pinch often has no trailing click: a click long after the gesture is a new tap.
   */
  const swallowClickAt = useRef<number | null>(null);
  const markGestureEnded = () => {
    swallowClickAt.current = Date.now();
  };

  const setZoom = useCallback((next: ZoomState) => {
    zoomRef.current = next;
    setZoomState(next);
  }, []);

  const endZoomGesture = useCallback(() => {
    if (isZoomed(zoomRef.current)) trackUi(UiElement.CALL_VIDEO_ZOOM, { value: 'zoomed' });
  }, []);

  const settleSoon = useCallback(() => {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null;
      endZoomGesture();
    }, ZOOM_SETTLE_MS);
  }, [endZoomGesture]);

  /** Focal point of a client position, in px from the viewport's centre. */
  const focalOf = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = gestureRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return { x: clientX - (rect.left + rect.width / 2), y: clientY - (rect.top + rect.height / 2) };
    },
    [gestureRef]
  );

  const zoomBy = useCallback(
    (factor: number, focal: Point) =>
      setZoom(zoomAround(zoomRef.current, factor, focal, sizeRef.current.base, sizeRef.current.viewport)),
    [setZoom]
  );
  const panBy = useCallback(
    (from: ZoomState, dx: number, dy: number) => panZoom(from, dx, dy, sizeRef.current.base, sizeRef.current.viewport),
    []
  );

  // The viewport or the fitted window changed size (window resize, rotation): keep the pan inside.
  const { width: baseW, height: baseH } = base;
  const { width: viewW, height: viewH } = viewport;
  useEffect(() => {
    const z = zoomRef.current;
    if (!isZoomed(z)) return;
    const next = panZoom(z, 0, 0, { width: baseW, height: baseH }, { width: viewW, height: viewH });
    if (next.x !== z.x || next.y !== z.y) setZoom(next);
  }, [baseW, baseH, viewW, viewH, setZoom]);

  // Back to fit when disabled, when the shown video changes, or when its shape changes (rotation).
  useEffect(() => {
    setZoom(ZOOM_FIT);
    pointers.current.clear();
    gesture.current = null;
  }, [enabled, resetKey, setZoom]);

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
    },
    []
  );

  // Trackpad pinch (ctrl+wheel in Chrome / Edge / Firefox; gesture events in Safari), scrolling while
  // zoomed, and the +/- keys. Native listeners: React's wheel listener is passive, so it could not
  // stop the browser from zooming the whole page.
  useEffect(() => {
    const el = gestureRef.current;
    if (!enabled || !el || typeof window === 'undefined') return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        zoomBy(Math.exp(-e.deltaY / 100), focalOf(e.clientX, e.clientY));
        settleSoon();
      } else if (isZoomed(zoomRef.current)) {
        e.preventDefault();
        setZoom(panBy(zoomRef.current, -e.deltaX, -e.deltaY));
      }
    };
    // Safari's gesture events also fire for a two-finger TOUCH pinch, which the pointer handlers
    // already follow: only a trackpad pinch (no pointers down) is handled here.
    const touchPinch = () => pointers.current.size > 0;
    let safariStart: ZoomState | null = null;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      safariStart = touchPinch() ? null : zoomRef.current;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      if (touchPinch()) return;
      const scale = (e as Event & { scale?: number }).scale ?? 1;
      if (!safariStart) safariStart = zoomRef.current;
      const { clientX = 0, clientY = 0 } = e as Event & { clientX?: number; clientY?: number };
      setZoom(zoomAround(safariStart, scale, focalOf(clientX, clientY), sizeRef.current.base, sizeRef.current.viewport));
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      const wasTrackpad = safariStart !== null;
      safariStart = null;
      if (wasTrackpad && !touchPinch()) endZoomGesture();
    };
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return; // leave the browser's own page zoom alone
      if (e.key === '+' || e.key === '=') zoomBy(ZOOM_STEP, { x: 0, y: 0 });
      else if (e.key === '-' || e.key === '_') zoomBy(1 / ZOOM_STEP, { x: 0, y: 0 });
      else return;
      settleSoon();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart);
    el.addEventListener('gesturechange', onGestureChange);
    el.addEventListener('gestureend', onGestureEnd);
    window.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('gestureend', onGestureEnd);
      window.removeEventListener('keydown', onKey);
    };
  }, [enabled, gestureRef, zoomBy, panBy, focalOf, settleSoon, setZoom, endZoomGesture]);

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (!enabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    swallowClickAt.current = null;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts;
      gesture.current = {
        start: zoomRef.current,
        startDistance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        moved: true,
        pinched: true,
      };
    } else if (pts.length === 1) {
      gesture.current = {
        start: zoomRef.current,
        downAt: { x: e.clientX, y: e.clientY },
        last: { x: e.clientX, y: e.clientY },
        moved: false,
        pinched: false,
      };
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    if (!enabled || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.pinched && pts.length >= 2 && g.startDistance && g.startMid) {
      const [a, b] = pts;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const { base: b0, viewport: v0 } = sizeRef.current;
      const zoomed = zoomAround(g.start, Math.hypot(a.x - b.x, a.y - b.y) / g.startDistance, focalOf(g.startMid.x, g.startMid.y), b0, v0);
      setZoom(panBy(zoomed, mid.x - g.startMid.x, mid.y - g.startMid.y));
      return;
    }
    if (!g.downAt || !g.last) return;
    if (!g.moved && isTapGesture(e.clientX - g.downAt.x, e.clientY - g.downAt.y)) return;
    // A drag is never a tap, zoomed or not: its trailing click must not toggle the controls.
    g.moved = true;
    if (isZoomed(zoomRef.current)) setZoom(panBy(zoomRef.current, e.clientX - g.last.x, e.clientY - g.last.y));
    g.last = { x: e.clientX, y: e.clientY };
  };

  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    if (!enabled || !pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (g.pinched) {
      if (pointers.current.size < 2) {
        gesture.current = null;
        pointers.current.clear();
        markGestureEnded();
        endZoomGesture();
      }
      return;
    }
    gesture.current = null;
    if (g.moved) {
      markGestureEnded();
      return;
    }
    // A tap: two in a row put a zoomed picture back to fit.
    const now = Date.now();
    const prev = lastTap.current;
    if (prev && now - prev.at <= DOUBLE_TAP_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= DOUBLE_TAP_SLOP_PX) {
      lastTap.current = null;
      if (isZoomed(zoomRef.current)) {
        setZoom(ZOOM_FIT);
        trackUi(UiElement.CALL_VIDEO_ZOOM, { value: 'reset' });
      }
      return;
    }
    lastTap.current = { at: now, x: e.clientX, y: e.clientY };
  };

  const onPointerCancel = (e: PointerEvent<HTMLElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
  };

  /** True (and consumed) when the click only ended a pan / pinch. */
  const consumeGestureClick = () => {
    const at = swallowClickAt.current;
    swallowClickAt.current = null;
    return at !== null && Date.now() - at < GESTURE_CLICK_MS;
  };

  return {
    zoom: enabled ? zoom : ZOOM_FIT,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
    consumeGestureClick,
  };
}
