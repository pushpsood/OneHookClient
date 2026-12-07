import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { UiElement, trackUi } from '../../lib/analytics/analytics';
import {
  handleDragScale,
  type Rect,
  type ResizedWindow,
  type ScreenSide,
  type Size,
} from '../../lib/call-video-layout';

/** A wheel / trackpad resize counts as ended after this long without another step. */
const RESIZE_SETTLE_MS = 250;
/** A gesture that changed the scale less than this is not a resize (nothing to report). */
const MIN_SCALE_CHANGE = 0.01;

/** Where a resize gesture began: the window's scale, its box and the corner that stays put. */
export interface ResizeStart {
  scale: number;
  rect: Rect;
  anchor: ScreenSide;
}

/** While a gesture runs: the live scale (already clamped) and where it began. */
export interface ResizeLive {
  scale: number;
  start: ResizeStart;
}

/**
 * Resizing ONE floating call window (round 4, §2): a two-finger pinch on it (touch), a trackpad
 * pinch / ctrl+scroll over it (desktop; Safari's gesture events for a trackpad pinch), or dragging
 * its small corner handle. The window keeps its shape (the parent scales its default size by
 * `scale`), the scale is clamped by `clamp` (the default size up to about 2.5x, never more than the
 * visible area) and when the gesture ends `commit` settles it (re-clamped inside the area, clear of
 * the other windows) and stores it for the call. `call.window_resize` is reported ONCE per gesture
 * that changed the size, with which window (`telemetryValue`).
 *
 * Every listener stops the event, so a pinch or ctrl+scroll on a small window never zooms the main
 * video or the page.
 */
export function useWindowResize(opts: {
  enabled: boolean;
  /** The window's current (stored, clamped) scale. */
  scale: number;
  /** The window's default size (scale 1): the handle drag is projected on its diagonal. */
  base: Size;
  clamp: (scale: number) => number;
  /** The window's resting box and the corner that stays put, read when a gesture begins. */
  begin: () => { rect: Rect; anchor: ScreenSide };
  /** The gesture ended with `scale` (clamped): settle the window and remember its size. */
  commit: (scale: number, start: ResizeStart) => void;
  /** `call.window_resize` value of this window right now. */
  telemetryValue: () => ResizedWindow;
  /** A pinch took over from a one-finger drag of the window: the drag must stop. */
  onPinchStart?: () => void;
}) {
  const [live, setLiveState] = useState<ResizeLive | null>(null);
  const liveRef = useRef<ResizeLive | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number } | null>(null);
  const handle = useRef<{ id: number; x: number; y: number } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detachWindow = useRef<(() => void) | null>(null);
  /** Set when a gesture ended, so its trailing click neither swaps nor expands. */
  const swallowClick = useRef(false);

  const setLive = useCallback((next: ResizeLive | null) => {
    liveRef.current = next;
    setLiveState(next);
  }, []);

  const beginGesture = useCallback((): ResizeLive => {
    const o = optsRef.current;
    const { rect, anchor } = o.begin();
    const next = { scale: o.scale, start: { scale: o.scale, rect, anchor } };
    setLive(next);
    return next;
  }, [setLive]);

  const update = useCallback(
    (scale: number) => {
      const current = liveRef.current;
      if (!current) return;
      const clamped = optsRef.current.clamp(scale);
      if (clamped !== current.scale) setLive({ scale: clamped, start: current.start });
    },
    [setLive]
  );

  const endGesture = useCallback(() => {
    if (settleTimer.current) {
      clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    const current = liveRef.current;
    if (!current) return;
    setLive(null);
    swallowClick.current = true;
    if (Math.abs(current.scale - current.start.scale) < MIN_SCALE_CHANGE) return;
    const o = optsRef.current;
    o.commit(current.scale, current.start);
    trackUi(UiElement.CALL_WINDOW_RESIZE, { value: o.telemetryValue() });
  }, [setLive]);

  // A disabled window (hidden, minimized away) drops any gesture in progress without committing.
  useEffect(() => {
    if (opts.enabled) return;
    pointers.current.clear();
    pinch.current = null;
    handle.current = null;
    detachWindow.current?.();
    if (liveRef.current) setLive(null);
  }, [opts.enabled, setLive]);

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
      detachWindow.current?.();
    },
    []
  );

  // ── Two-finger pinch on the window (touch / pen) ─────────────────────────────────────────────
  const distance = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) || 1 : 1;
  };
  const watchWindow = () => {
    if (detachWindow.current || typeof window === 'undefined') return;
    const move = (ev: globalThis.PointerEvent) => {
      if (!pointers.current.has(ev.pointerId)) return;
      pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      const p = pinch.current;
      const current = liveRef.current;
      if (p && current && pointers.current.size >= 2) update(current.start.scale * (distance() / p.distance));
    };
    const up = (ev: globalThis.PointerEvent) => {
      if (!pointers.current.delete(ev.pointerId)) return;
      if (pinch.current && pointers.current.size < 2) {
        pinch.current = null;
        endGesture();
      }
      if (pointers.current.size === 0) detach();
    };
    const detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      detachWindow.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    detachWindow.current = detach;
  };

  /**
   * Call first from the window's pointerdown. Returns true when this press turned the gesture into a
   * pinch (the second finger): the caller must not start (and has been told to stop) a drag.
   */
  const onWindowPointerDown = (e: PointerEvent<HTMLElement>): boolean => {
    if (!optsRef.current.enabled) return false;
    swallowClick.current = false;
    if (e.pointerType === 'mouse') return false; // a mouse has one pointer: the handle and ctrl+scroll resize
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    watchWindow();
    if (pointers.current.size === 2 && !pinch.current) {
      e.stopPropagation();
      optsRef.current.onPinchStart?.();
      beginGesture();
      pinch.current = { distance: distance() };
      return true;
    }
    return pointers.current.size > 2 || pinch.current !== null;
  };

  // ── Trackpad pinch / ctrl+scroll over the window ────────────────────────────────────────────
  const [element, setElement] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const el = element;
    if (!el || !opts.enabled) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault(); // not the browser's page zoom
      e.stopPropagation(); // not the main video's zoom
      const current = liveRef.current ?? beginGesture();
      update(current.scale * Math.exp(-e.deltaY / 100));
      if (settleTimer.current) clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(endGesture, RESIZE_SETTLE_MS);
    };
    // Safari: gesture events for a trackpad pinch (a touch pinch is followed by the pointers above).
    let safari = false;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (pointers.current.size > 0) return;
      safari = true;
      beginGesture();
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const current = liveRef.current;
      if (!safari || !current) return;
      update(current.start.scale * ((e as Event & { scale?: number }).scale ?? 1));
    };
    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (!safari) return;
      safari = false;
      endGesture();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGestureStart);
    el.addEventListener('gesturechange', onGestureChange);
    el.addEventListener('gestureend', onGestureEnd);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGestureChange);
      el.removeEventListener('gestureend', onGestureEnd);
    };
  }, [element, opts.enabled, beginGesture, update, endGesture]);

  // ── The corner handle ─────────────────────────────────────────────────────────────────────────
  const handleHandlers = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!optsRef.current.enabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation(); // not a drag of the window, not the stage's zoom
      e.preventDefault();
      swallowClick.current = false;
      handle.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      beginGesture();
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const h = handle.current;
      const current = liveRef.current;
      if (!h || h.id !== e.pointerId || !current) return;
      e.stopPropagation();
      const { start } = current;
      update(handleDragScale(start.scale, optsRef.current.base, start.anchor, e.clientX - h.x, e.clientY - h.y));
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const h = handle.current;
      if (!h || h.id !== e.pointerId) return;
      e.stopPropagation();
      handle.current = null;
      endGesture();
    },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => {
      if (handle.current?.id !== e.pointerId) return;
      handle.current = null;
      endGesture();
    },
  };

  /** True (and consumed) when this click only ended a resize. Keyboard activation (detail 0) never is. */
  const consumeResizeClick = (e: MouseEvent<HTMLElement>): boolean => {
    const swallow = swallowClick.current && e.detail !== 0;
    swallowClick.current = false;
    return swallow;
  };

  return {
    /** Non-null while a gesture runs (the window is drawn at `live.scale`, anchored at its corner). */
    live,
    /** Attach to the window element (ctrl+scroll / trackpad pinch over it). */
    ref: setElement,
    onWindowPointerDown,
    handleHandlers,
    consumeResizeClick,
  };
}
