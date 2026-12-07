import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Eye, EyeOff, Maximize2, Mic, MicOff, PhoneOff, UserRound, UserRoundX } from 'lucide-react';
import type { ScreenShareState } from '../../lib/call-session';
import { UiElement, trackProps, type UiElementId } from '../../lib/analytics/analytics';
import {
  MINIMIZED_PEER_DEFAULT,
  clampPipPosition,
  isTapGesture,
  pipCornerPosition,
  placementPosition,
  placementPositionAvoiding,
  positionAvoiding,
  resizeAnchor,
  resizeAround,
  settlePlacementAvoiding,
  settleResizedWindow,
  stackedRowPositions,
  stackedWindowPosition,
  widgetFloorY,
  widgetLayout,
  type PipLayout,
  type PipPlacement,
  type Point,
  type Rect,
  type ScreenSide,
  type Size,
} from '../../lib/call-video-layout';

/**
 * Pieces of the MINIMIZED call: two SEPARATE draggable boxes (§5). The other person's box (with the
 * call controls) is not a separate surface: {@link InCallScreen} keeps its root, its main video and
 * its remote <audio> mounted and only changes layout, so minimizing never re-binds media,
 * renegotiates or stops audio. My own camera is a second, separate box, stacked above theirs by
 * default. This module holds the minimized-only UI (status row, compact controls, the share prompt
 * and banners) and the placement + duration helpers it needs.
 */

/** "m:ss" under an hour, "h:mm:ss" from there. Negative / NaN input reads as 0:00. */
export function formatCallDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The live call duration, ticking once a second while `enabled`; null until the call connects. */
export function useCallDuration(
  connectedAt: number | null,
  enabled: boolean,
  now: () => number = Date.now
): string | null {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled || connectedAt === null) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [enabled, connectedAt]);
  void tick; // re-render trigger only
  return connectedAt === null ? null : formatCallDuration(now() - connectedAt);
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Marks an element the floating call widget must stay above (the chat composer, the tab bar). */
export const CALL_WIDGET_FLOOR_ATTR = 'data-call-widget-floor';

export interface WidgetInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
  rtl?: boolean;
}

interface WidgetEnv {
  viewportWidth: number;
  floorY: number;
  width: number;
  height: number;
}

/** The floors' top edges and the visible viewport, read from the page. */
function readWidgetEnv(root: HTMLElement | null, safeBottom: number): WidgetEnv {
  const vv = window.visualViewport;
  const viewportBottom = vv ? vv.offsetTop + vv.height : document.documentElement.clientHeight || window.innerHeight;
  const floorTops: number[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(`[${CALL_WIDGET_FLOOR_ATTR}]`)) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue; // not shown (e.g. the phone tab bar on desktop)
    floorTops.push(rect.top);
  }
  // The layout viewport's width without a scrollbar (fixed elements are placed in it); the bottom is
  // the VISIBLE viewport's, so an on-screen keyboard lifts the floor.
  return {
    viewportWidth: document.documentElement.clientWidth || window.innerWidth,
    floorY: widgetFloorY({ floorTops, viewportBottom, safeAreaBottom: floorTops.length ? 0 : safeBottom }),
    width: root?.offsetWidth ?? 0,
    height: root?.offsetHeight ?? 0,
  };
}

function sameEnv(a: WidgetEnv, b: WidgetEnv): boolean {
  return a.viewportWidth === b.viewportWidth && a.floorY === b.floorY && a.width === b.width && a.height === b.height;
}

/** A camera box while minimized: stacked on the primary box until the user moves it. */
type StackedPlacement = { kind: 'stacked' } | PipPlacement;

/**
 * The minimized call's boxes: `peer` is the primary box (the root, with the controls: the other
 * person's video, or the screen they share); `self` my camera; `peerCam` the other person's camera
 * while their screen is the primary box (round 4, §1).
 */
export type WidgetBox = 'peer' | 'self' | 'peerCam';

/** The camera boxes in row order (leading to trailing): theirs, then mine. */
const CAMERA_BOXES = ['peerCam', 'self'] as const;
type CameraBox = (typeof CAMERA_BOXES)[number];

/** A resize in progress on one box: its live size and where the gesture began. */
export interface WidgetResizing {
  box: WidgetBox;
  size: Size;
  start: { rect: Rect; anchor: ScreenSide };
}

/**
 * Where the minimized call's SEPARATE boxes sit (§5, round 4 §1), and dragging them:
 *  - the primary box (the root, with the controls) starts at the BOTTOM-TRAILING corner,
 *    {@link WIDGET_MARGIN} from the side and the SAME gap above the chat composer / tab bar (any
 *    element marked {@link CALL_WIDGET_FLOOR_ATTR}), else above the bottom of the visible screen;
 *  - the camera boxes (mine when shown; theirs while their screen is the primary box) start
 *    TOGETHER directly ABOVE it, side by side in one row with the same gap ({@link stackedRowPositions}),
 *    and follow it until the user moves them; a box pulled out of the row is placed on its own and
 *    the rest of the row closes up;
 *  - every box can be dragged anywhere and snaps to a corner when released near one; it never
 *    settles over another box or in a corner another box occupies, never below the floor and never
 *    under the top bar / conversation header. Where the user put a box is kept for the call (this
 *    hook lives as long as the call surface).
 *  - a resize (round 4, §2) settles the same way: {@link WidgetPlacement.resize}.
 * When the composer grows (keyboard, several lines) or the page changes, the boxes move up to keep
 * the gap.
 *
 * Window listeners (no pointer capture) so a press still lands as a click on the box when it was a
 * tap (expand); a real drag swallows that trailing click.
 */
export function useWidgetPlacement(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  insets: WidgetInsets,
  self: { size: Size; shown: boolean },
  peerCam: { size: Size; shown: boolean } = { size: { width: 0, height: 0 }, shown: false },
  resizing: WidgetResizing | null = null
) {
  const [env, setEnv] = useState<WidgetEnv>({ viewportWidth: 0, floorY: 0, width: 0, height: 0 });
  const [peerPlacement, setPeerPlacement] = useState<PipPlacement>(MINIMIZED_PEER_DEFAULT);
  const [selfPlacement, setSelfPlacement] = useState<StackedPlacement>({ kind: 'stacked' });
  const [camPlacement, setCamPlacement] = useState<StackedPlacement>({ kind: 'stacked' });
  const [drag, setDrag] = useState<{ box: WidgetBox; position: Point } | null>(null);
  const insetsRef = useRef(insets);
  insetsRef.current = insets;
  const suppressClick = useRef<WidgetBox | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);

  const remeasure = useCallback(() => {
    if (typeof window === 'undefined') return;
    const next = readWidgetEnv(rootRef.current, insetsRef.current.bottom);
    setEnv((prev) => (sameEnv(prev, next) ? prev : next));
  }, [rootRef]);

  useIsomorphicLayoutEffect(() => {
    if (enabled) remeasure();
  });

  useEffect(() => () => stopDrag.current?.(), []);
  useEffect(() => {
    if (!enabled) stopDrag.current?.();
  }, [enabled]);

  // Re-read the floor whenever it can move: resize, the on-screen keyboard (visual viewport), the
  // composer growing, or the page under the boxes changing (another tab, a conversation opening).
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      const run = () => {
        frame = null;
        remeasure();
        observeFloors();
      };
      frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : (setTimeout(run, 16) as unknown as number);
    };
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    const observed = new Set<Element>();
    const observeFloors = () => {
      if (!resizeObserver) return;
      const current = new Set<Element>(document.querySelectorAll(`[${CALL_WIDGET_FLOOR_ATTR}]`));
      if (rootRef.current) current.add(rootRef.current);
      for (const el of observed) if (!current.has(el)) resizeObserver.unobserve(el);
      for (const el of current) if (!observed.has(el)) resizeObserver.observe(el);
      observed.clear();
      for (const el of current) observed.add(el);
    };
    observeFloors();
    const mutations = typeof MutationObserver !== 'undefined' ? new MutationObserver(schedule) : null;
    mutations?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    return () => {
      if (frame !== null) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        clearTimeout(frame as unknown as ReturnType<typeof setTimeout>);
      }
      resizeObserver?.disconnect();
      mutations?.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, [enabled, remeasure, rootRef]);

  // The placement area (every box uses it, sized for that box).
  const area: Omit<PipLayout, 'pipWidth' | 'pipHeight'> = (() => {
    const { pipWidth: _w, pipHeight: _h, ...rest } = widgetLayout({
      viewportWidth: env.viewportWidth,
      floorY: env.floorY,
      widgetWidth: 0,
      widgetHeight: 0,
      safeArea: insets,
      rtl: insets.rtl,
    });
    void _w;
    void _h;
    return rest;
  })();
  const layoutFor = (size: Size): PipLayout => ({ ...area, pipWidth: size.width, pipHeight: size.height });

  const liveSize = (box: WidgetBox, size: Size) => (resizing?.box === box ? resizing.size : size);
  const peerSize = liveSize('peer', { width: env.width, height: env.height });
  const sizes: Record<CameraBox, Size> = { self: liveSize('self', self.size), peerCam: liveSize('peerCam', peerCam.size) };
  const shown: Record<CameraBox, boolean> = { self: self.shown, peerCam: peerCam.shown };
  const placements: Record<CameraBox, StackedPlacement> = { self: selfPlacement, peerCam: camPlacement };

  /**
   * A resize in progress: the box at its live size, its anchor corner kept still. A box still in the
   * stacked row grows within the row instead (the row is laid out with its live size).
   */
  const resizingPosition = (box: WidgetBox): Point | null => {
    if (!resizing || resizing.box !== box) return null;
    if (box !== 'peer' && placements[box].kind === 'stacked') return null;
    return clampPipPosition(resizeAround(resizing.start.rect, resizing.size, resizing.start.anchor), layoutFor(resizing.size));
  };

  // The primary box: where it was put (or is being dragged / resized).
  const peerPosition =
    drag?.box === 'peer'
      ? drag.position
      : resizingPosition('peer') ?? placementPosition(peerPlacement, layoutFor(peerSize));
  const peerRect: Rect = { ...peerPosition, ...peerSize };

  /** The stacked row on `anchor` with these boxes (one size overridden, for a resize). */
  const rowPositions = (anchor: Rect, override?: { box: CameraBox; size: Size }) => {
    const row = CAMERA_BOXES.filter((b) => shown[b] && placements[b].kind === 'stacked');
    const at = stackedRowPositions(
      anchor,
      row.map((b) => (override?.box === b ? override.size : sizes[b])),
      area
    );
    const out: Partial<Record<CameraBox, Point>> = {};
    row.forEach((b, i) => (out[b] = at[i]));
    return out;
  };

  // The camera boxes: placed ones first (each clear of the primary box and of the placed boxes
  // before it), then the stacked row (clear of the placed ones). While a box is dragged the others
  // stay where they are; only the dragged one may pass over them.
  const positions: Partial<Record<CameraBox, Point>> = {};
  const rects: Rect[] = [];
  const draggingCamera = drag && drag.box !== 'peer' ? drag.box : null;
  for (const b of CAMERA_BOXES) {
    if (!shown[b]) continue;
    const placement = placements[b];
    if (placement.kind === 'stacked') continue;
    const live = drag?.box === b ? drag.position : resizingPosition(b);
    const p =
      live ??
      (drag
        ? placementPosition(placement, layoutFor(sizes[b]))
        : placementPositionAvoiding(placement, layoutFor(sizes[b]), [peerRect, ...rects]));
    positions[b] = p;
    rects.push({ ...p, ...sizes[b] });
  }
  const row = rowPositions(peerRect);
  for (const b of CAMERA_BOXES) {
    const p = row[b];
    if (!p) continue;
    const live = drag?.box === b ? drag.position : resizingPosition(b);
    positions[b] = live ?? (draggingCamera || drag?.box === 'peer' ? p : positionAvoiding(p, layoutFor(sizes[b]), rects));
  }
  const zero: Point = { x: 0, y: 0 };
  const selfPosition = positions.self ?? stackedWindowPosition(peerRect, layoutFor(sizes.self));
  const camPosition = positions.peerCam ?? zero;
  const rectOf = (box: WidgetBox): Rect | null => {
    if (box === 'peer') return peerRect;
    if (!shown[box]) return null;
    return { ...(box === 'self' ? selfPosition : camPosition), ...sizes[box] };
  };

  /**
   * The corner of `box` that stays put while it is resized: for a box in the stacked row, the one
   * facing the primary box (the row rests on it, trailing edges in line); otherwise the one facing
   * the nearest screen corner ({@link resizeAnchor}).
   */
  const anchorOf = (box: WidgetBox): ScreenSide => {
    const rect = rectOf(box) ?? { x: 0, y: 0, width: 0, height: 0 };
    if (box !== 'peer' && placements[box].kind === 'stacked') {
      return {
        right: peerRect.x + peerRect.width / 2 >= area.stageWidth / 2,
        bottom: rect.y + rect.height <= peerRect.y,
      };
    }
    return resizeAnchor(rect, area);
  };

  const live = useRef({ peerRect, rectOf, layoutFor, placements, shown, area, rowPositions, positions: { peer: peerPosition, self: selfPosition, peerCam: camPosition } });
  live.current = { peerRect, rectOf, layoutFor, placements, shown, area, rowPositions, positions: { peer: peerPosition, self: selfPosition, peerCam: camPosition } };

  const setPlacementOf = (box: WidgetBox, placement: PipPlacement) => {
    if (box === 'peer') setPeerPlacement(placement);
    else if (box === 'self') setSelfPlacement(placement);
    else setCamPlacement(placement);
  };

  /** The other shown boxes a released / resized `box` must keep clear of. */
  const othersOf = (box: WidgetBox): Rect[] => {
    const l = live.current;
    const out: Rect[] = [];
    for (const other of ['peer', ...CAMERA_BOXES] as const) {
      if (other === box) continue;
      // The stacked row follows the primary box and re-flows around a box that leaves or grows in
      // it: its boxes are not in the way of the primary box, nor of another box of the row.
      const rowBox = box !== 'peer' && l.placements[box].kind === 'stacked';
      if ((box === 'peer' || rowBox) && other !== 'peer' && l.placements[other].kind === 'stacked') continue;
      const r = l.rectOf(other);
      if (r) out.push(r);
    }
    return out;
  };

  const startDrag = useCallback(
    (box: WidgetBox, e: PointerEvent<HTMLElement>) => {
      suppressClick.current = null;
      if (!enabled || typeof window === 'undefined') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stopDrag.current?.();
      const origin = live.current.positions[box];
      const d = { id: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false };
      const sizeOf = () => {
        const r = live.current.rectOf(box);
        return r ? { width: r.width, height: r.height } : { width: 0, height: 0 };
      };
      const at = (ev: globalThis.PointerEvent): Point =>
        clampPipPosition({ x: origin.x + ev.clientX - d.startX, y: origin.y + ev.clientY - d.startY }, live.current.layoutFor(sizeOf()));
      const move = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== d.id) return;
        if (!d.moved && isTapGesture(ev.clientX - d.startX, ev.clientY - d.startY)) return;
        d.moved = true;
        setDrag({ box, position: at(ev) });
      };
      const up = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== d.id) return;
        if (d.moved) {
          suppressClick.current = box;
          setPlacementOf(box, settlePlacementAvoiding(at(ev), live.current.layoutFor(sizeOf()), othersOf(box)));
        }
        setDrag(null);
        stop();
      };
      const cancel = () => {
        setDrag(null);
        stop();
      };
      const stop = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        stopDrag.current = null;
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', cancel);
      stopDrag.current = stop;
    },
    // othersOf / setPlacementOf read live refs and state setters only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled]
  );

  /** Stop a drag in progress without moving the box (a pinch took over). */
  const cancelDrag = useCallback(() => {
    stopDrag.current?.();
    setDrag(null);
  }, []);

  /**
   * A resize of `box` ended at `scale` (round 4, §2): settle it ({@link settleResizedWindow}: kept
   * inside the area and clear of the other boxes, smaller if it cannot be) and return the scale to
   * remember. A box in a corner stays in it; a placed box keeps its anchor corner; a stacked box
   * stays in the row.
   */
  const resize = (
    box: WidgetBox,
    input: { scale: number; base: Size; chrome?: Size; minWidth?: number; start: { rect: Rect; anchor: ScreenSide } }
  ): number => {
    const l = live.current;
    const placement: StackedPlacement = box === 'peer' ? peerPlacement : l.placements[box];
    const result = settleResizedWindow({
      scale: input.scale,
      base: input.base,
      chrome: input.chrome,
      minWidth: input.minWidth,
      area: l.area,
      avoid: othersOf(box),
      positionAt: (size, layout) => {
        if (placement.kind === 'stacked' && box !== 'peer') {
          return l.rowPositions(l.peerRect, { box, size })[box] ?? input.start.rect;
        }
        if (placement.kind === 'corner') return pipCornerPosition(placement.corner, layout);
        return resizeAround(input.start.rect, size, input.start.anchor);
      },
    });
    if (result.settled) setPlacementOf(box, result.settled);
    else if (placement.kind === 'free') setPlacementOf(box, { kind: 'free', position: result.position });
    return result.scale;
  };

  /** True (and consumed) when this click only ended a drag of `box`. Keyboard activation (detail 0) never is. */
  const consumeDragClick = useCallback((box: WidgetBox, e: MouseEvent<HTMLElement>) => {
    const swallow = suppressClick.current === box && e.detail !== 0;
    suppressClick.current = null;
    return swallow;
  }, []);

  return {
    /** The primary box (the root). */
    position: peerPosition,
    /** My own box (sized `self.size`). */
    selfPosition,
    /** The other person's camera box while their screen is the primary box. */
    peerCamPosition: camPosition,
    dragging: drag?.box ?? null,
    peerPlacement,
    selfPlacement,
    peerCamPlacement: camPlacement,
    /** The placement area (for clamping a box's size to the room it has). */
    area,
    rectOf,
    anchorOf,
    resize,
    cancelDrag,
    onPeerPointerDown: (e: PointerEvent<HTMLElement>) => startDrag('peer', e),
    onSelfPointerDown: (e: PointerEvent<HTMLElement>) => startDrag('self', e),
    onPeerCamPointerDown: (e: PointerEvent<HTMLElement>) => startDrag('peerCam', e),
    consumePeerDragClick: (e: MouseEvent<HTMLElement>) => consumeDragClick('peer', e),
    consumeSelfDragClick: (e: MouseEvent<HTMLElement>) => consumeDragClick('self', e),
    consumePeerCamDragClick: (e: MouseEvent<HTMLElement>) => consumeDragClick('peerCam', e),
  };
}

/** Where a minimized box sits, for `data-placement`: in the row, a corner, or where it was dropped. */
export function placementLabel(placement: StackedPlacement): string {
  return placement.kind === 'stacked' ? 'stacked' : placement.kind === 'corner' ? placement.corner : 'free';
}

/** The ticking call duration (m:ss, h:mm:ss past an hour), or `fallback` before the call connects. */
export function CallDurationText({ connectedAt, fallback = '' }: { connectedAt: number | null; fallback?: string }) {
  const duration = useCallDuration(connectedAt, connectedAt !== null);
  return <>{duration ?? fallback}</>;
}

/**
 * The other person's minimized window's own content: who and how long, the screen-share prompt and
 * the sharer's banners (so a request that arrives while minimized can still be answered, and a
 * pending one cancelled), and compact Mute / [my video] / [their video] / Expand / End controls. The
 * body (name, status, video) is one button that restores the full-screen call.
 */
export function MinimizedCallPanel({
  peerName,
  isVideo,
  statusFallback,
  connectedAt,
  reconnecting,
  muted,
  showAvatar,
  screenShareState,
  screenRequest,
  shareBanner,
  selfViewVisible,
  peerVideoVisible,
  expandRef,
  onToggleMute,
  onToggleSelfView,
  onTogglePeerVideo,
  onHangup,
  onExpand,
  onAcceptScreenShare,
  onDeclineScreenShare,
  onCancelScreenShare,
  onBodyPointerDown,
  consumeDragClick,
}: {
  peerName: string;
  isVideo: boolean;
  /** The call state ("Ringing…") shown until the call connects. */
  statusFallback: string;
  /** Epoch ms the call connected: the status line is then the ticking duration. */
  connectedAt: number | null;
  /** The connected call dropped: "Reconnecting…" replaces the duration. */
  reconnecting: boolean;
  muted: boolean;
  /** Show the peer's initial (no live / shown video and no shared screen in the window). */
  showAvatar: boolean;
  screenShareState: ScreenShareState;
  screenRequest: string | null;
  /** The sharer's banner text (waiting / declined / didn't answer / sharing), if any. */
  shareBanner: string | null;
  /** My own video window while minimized (§6, hidden by default). Undefined: no toggle (voice call). */
  selfViewVisible?: boolean;
  /** The other person's video (§5, one setting for both modes). Undefined: no toggle (voice call). */
  peerVideoVisible?: boolean;
  expandRef: RefObject<HTMLButtonElement | null>;
  onToggleMute: () => void;
  onToggleSelfView?: () => void;
  onTogglePeerVideo?: () => void;
  onHangup: () => void;
  onExpand: () => void;
  onAcceptScreenShare: () => void;
  onDeclineScreenShare: () => void;
  onCancelScreenShare?: () => void;
  /** Starts dragging the box (a press on its body). */
  onBodyPointerDown?: (e: PointerEvent<HTMLElement>) => void;
  /** True when the click only ended a drag (it must not expand). */
  consumeDragClick?: (e: MouseEvent<HTMLElement>) => boolean;
}) {
  const detail =
    screenShareState === 'receiving' ? 'Viewing shared screen' : shareBanner;
  return (
    <>
      {/* Persistent live region: a share request that arrives while minimized is announced. */}
      <p className="sr-only" aria-live="assertive">
        {screenRequest ? `${peerName} wants to share their screen.` : ''}
      </p>

      {/* Tap anywhere on the other person's box to return to the full-screen call; drag it to move
          it (it snaps to a corner when released near one). */}
      <button
        type="button"
        className="absolute inset-0 z-0 w-full h-full cursor-pointer touch-none select-none rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white"
        aria-label={`Return to ${isVideo ? 'video' : 'voice'} call with ${peerName}`}
        title="Return to call (drag to move)"
        data-testid="call-widget-body"
        onPointerDown={onBodyPointerDown}
        onClick={(e) => {
          if (consumeDragClick?.(e)) return;
          onExpand();
        }}
        {...trackProps(UiElement.CALL_EXPAND, { value: 'widget' })}
      />

      <div className="pointer-events-none relative flex items-center gap-3 px-3 pt-2.5 pb-2 min-w-0">
        {showAvatar && (
          <span
            className="shrink-0 w-9 h-9 rounded-full bg-white/10 flex items-center justify-center text-base font-semibold"
            aria-hidden="true"
            data-testid="call-widget-avatar"
          >
            {peerName.charAt(0).toUpperCase()}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" data-testid="call-widget-name">
            {peerName}
          </p>
          <p
            className="truncate text-xs text-white/70 tabular-nums"
            data-testid="call-widget-status"
          >
            {reconnecting ? 'Reconnecting…' : <CallDurationText connectedAt={connectedAt} fallback={statusFallback} />}
            {detail ? ` · ${detail}` : ''}
          </p>
        </div>
      </div>

      {screenShareState === 'requesting' && onCancelScreenShare && (
        <div className="relative z-10 mx-2 mb-2 flex items-center justify-end" data-testid="call-widget-share-waiting">
          <button
            type="button"
            {...trackProps(UiElement.CALL_SCREEN_SHARE_CANCEL)}
            onClick={onCancelScreenShare}
            className="h-8 px-3 rounded-lg bg-white/15 text-white text-xs font-semibold hover:bg-white/25 transition-colors cursor-pointer"
          >
            Cancel sharing request
          </button>
        </div>
      )}

      {screenRequest && (
        <div
          className="relative z-10 mx-2 mb-2 rounded-xl bg-surface-card text-text p-3 text-center shadow-lg"
          role="dialog"
          aria-label="Screen share request"
          data-testid="call-widget-share-request"
        >
          <p className="text-xs font-medium">{peerName} wants to share their screen</p>
          <p className="mt-0.5 text-[11px] text-text-muted">You'll see their screen; they can stop any time.</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              {...trackProps(UiElement.CALL_SCREEN_SHARE_RESPOND, { value: 'decline' })}
              onClick={onDeclineScreenShare}
              className="flex-1 h-8 rounded-lg bg-surface-hover text-text text-xs font-semibold hover:bg-surface transition-colors cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              {...trackProps(UiElement.CALL_SCREEN_SHARE_RESPOND, { value: 'accept' })}
              onClick={onAcceptScreenShare}
              className="flex-1 h-8 rounded-lg bg-accent text-white text-xs font-semibold hover:opacity-90 transition-colors cursor-pointer"
            >
              Accept
            </button>
          </div>
        </div>
      )}

      <div
        className="relative z-10 flex items-center justify-center gap-2 px-3 pb-3"
        data-testid="call-widget-controls"
      >
        <WidgetButton
          onClick={onToggleMute}
          active={muted}
          label={muted ? 'Unmute microphone' : 'Mute microphone'}
          trackId={UiElement.CALL_MUTE}
          trackValue={muted ? 'off' : 'on'}
        >
          {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
        </WidgetButton>
        {selfViewVisible !== undefined && onToggleSelfView && (
          <WidgetButton
            onClick={onToggleSelfView}
            active={selfViewVisible}
            label={selfViewVisible ? 'Hide my video' : 'Show my video'}
            trackId={UiElement.CALL_WIDGET_SELF_VIEW}
            trackValue={selfViewVisible ? 'off' : 'on'}
          >
            {selfViewVisible ? <UserRound className="w-5 h-5" /> : <UserRoundX className="w-5 h-5" />}
          </WidgetButton>
        )}
        {peerVideoVisible !== undefined && onTogglePeerVideo && (
          <WidgetButton
            onClick={onTogglePeerVideo}
            active={!peerVideoVisible}
            label={peerVideoVisible ? `Hide ${peerName}'s video` : `Show ${peerName}'s video`}
            trackId={UiElement.CALL_PEER_VIDEO}
            trackValue={peerVideoVisible ? 'off' : 'on'}
          >
            {peerVideoVisible ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
          </WidgetButton>
        )}
        <button
          ref={expandRef}
          type="button"
          onClick={onExpand}
          aria-label="Expand call"
          title="Expand call"
          {...trackProps(UiElement.CALL_EXPAND, { value: 'button' })}
          className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25 transition-colors cursor-pointer"
        >
          <Maximize2 className="w-5 h-5" />
        </button>
        <button
          type="button"
          {...trackProps(UiElement.CALL_END)}
          onClick={onHangup}
          aria-label="Hang up"
          title="Hang up"
          className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-red-500 text-white hover:bg-red-600 transition-colors cursor-pointer"
        >
          <PhoneOff className="w-5 h-5" />
        </button>
      </div>
    </>
  );
}

function WidgetButton({
  onClick,
  active,
  label,
  trackId,
  trackValue,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  label: string;
  trackId: UiElementId;
  trackValue?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      {...trackProps(trackId, trackValue !== undefined ? { value: trackValue } : {})}
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`w-10 h-10 shrink-0 flex items-center justify-center rounded-full transition-colors cursor-pointer ${
        active ? 'bg-white text-neutral-900' : 'bg-white/15 text-white hover:bg-white/25'
      }`}
    >
      {children}
    </button>
  );
}
