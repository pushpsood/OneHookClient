/**
 * Pure layout / visibility logic for the VIDEO call surface (InCallScreen). No React and no DOM, so it
 * runs under the Node test runner:
 *
 *  - the small self-view window (picture-in-picture): free placement anywhere inside the call area,
 *    snapping to one of its four corners when released near it, clamping while dragging, and the
 *    tap-vs-drag decision. The same geometry places the minimized call widget above the composer /
 *    tab bar (bottom gap = side margin);
 *  - video shape: every video is shown whole (aspect-fit) in a window of its own shape, and the
 *    viewer's zoom (1x-4x) / pan. Zoomed in, the picture uses the whole call area (not just its
 *    fitted window); panning is clamped to the picture's edges within that area, and an axis on
 *    which the zoomed picture is still smaller than the area stays centred;
 *  - which feed is shown big and which small (swap), including mirroring, the self-view and
 *    peer-video toggles, both camera windows during a screen share and the side-by-side layout for
 *    a portrait screen share on a wide screen;
 *  - the visible call area (§1): the main picture is fitted above the controls bar and below the
 *    top strip while they are shown, and grows into the freed space when they are hidden;
 *  - two small windows on one screen never take each other's corner or overlap (§4, §5);
 *  - the minimized call: two separate draggable boxes, the other person's at the bottom-trailing
 *    corner above the composer / tab bar and mine stacked directly above it (§5);
 *  - when the controls may auto-hide, and a small timer-driven controller for show / hide / toggle.
 *
 * Swapping only changes which MediaStream each <video> element renders. It never touches the tracks,
 * the peer connection or the session, so it can never restart or renegotiate media.
 */
import type { CallSessionState, ScreenShareState } from './call-session';

// ── Small window geometry ─────────────────────────────────────────────────────────────────────────

export type PipCorner = 'top-leading' | 'top-trailing' | 'bottom-leading' | 'bottom-trailing';

export const PIP_CORNERS: readonly PipCorner[] = [
  'top-leading',
  'top-trailing',
  'bottom-leading',
  'bottom-trailing',
];

/** Where the small window starts on every call. */
export const DEFAULT_PIP_CORNER: PipCorner = 'top-trailing';
/** Small window size in CSS px (portrait, like a phone camera). */
export const PIP_WIDTH = 100;
export const PIP_HEIGHT = 150;
/** Gap between the small window and the screen edge / top strip / controls. */
export const PIP_MARGIN = 12;
/** A press that moves less than this (px, either axis) is a tap (swap), not a drag. */
export const TAP_SLOP_PX = 8;

export interface Point {
  x: number;
  y: number;
}

export interface PipLayout {
  stageWidth: number;
  stageHeight: number;
  pipWidth: number;
  pipHeight: number;
  margin: number;
  /** Space reserved at the top: the safe area plus the top strip while it is shown. */
  topInset: number;
  /** Space reserved at the bottom: the controls (+ captions) while shown, else the bottom safe area. */
  bottomInset: number;
  leftInset?: number;
  rightInset?: number;
  /** Right-to-left layout: "leading" is the right edge. */
  rtl?: boolean;
}

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * The area the small window's top-left corner may occupy. When the stage is too small for the insets
 * the bounds collapse onto the screen itself, so the window can never leave the screen.
 */
function pipBounds(layout: PipLayout): Bounds {
  const screenMaxX = Math.max(0, layout.stageWidth - layout.pipWidth);
  const screenMaxY = Math.max(0, layout.stageHeight - layout.pipHeight);
  const minX = clamp((layout.leftInset ?? 0) + layout.margin, 0, screenMaxX);
  const maxX = clamp(layout.stageWidth - (layout.rightInset ?? 0) - layout.margin - layout.pipWidth, minX, screenMaxX);
  const minY = clamp(layout.topInset + layout.margin, 0, screenMaxY);
  const maxY = clamp(layout.stageHeight - layout.bottomInset - layout.margin - layout.pipHeight, minY, screenMaxY);
  return { minX, maxX, minY, maxY };
}

/** Top-left position (stage px) of the small window when it sits in `corner`. */
export function pipCornerPosition(corner: PipCorner, layout: PipLayout): Point {
  const b = pipBounds(layout);
  const leading = corner.endsWith('-leading');
  const left = layout.rtl ? !leading : leading;
  return {
    x: left ? b.minX : b.maxX,
    y: corner.startsWith('top-') ? b.minY : b.maxY,
  };
}

/** Keep a dragged position on screen (and clear of the top strip / controls). */
export function clampPipPosition(position: Point, layout: PipLayout): Point {
  const b = pipBounds(layout);
  return { x: clamp(position.x, b.minX, b.maxX), y: clamp(position.y, b.minY, b.maxY) };
}

/** The corner whose snap position is closest to where the window was released. */
export function nearestPipCorner(position: Point, layout: PipLayout): PipCorner {
  let best: PipCorner = DEFAULT_PIP_CORNER;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const corner of PIP_CORNERS) {
    const p = pipCornerPosition(corner, layout);
    const distance = (p.x - position.x) ** 2 + (p.y - position.y) ** 2;
    if (distance < bestDistance) {
      best = corner;
      bestDistance = distance;
    }
  }
  return best;
}

// ── Free placement with corner snapping ───────────────────────────────────────────────────────────

/** A release this close (px, on both axes) to a corner's snap position snaps there. */
export const PIP_SNAP_DISTANCE = 48;

/** Where a small window sits: snapped to a corner, or wherever it was dropped. */
export type PipPlacement = { kind: 'corner'; corner: PipCorner } | { kind: 'free'; position: Point };

/** Top-left position of a placement in the current layout (a free spot is re-clamped to fit). */
export function placementPosition(placement: PipPlacement, layout: PipLayout): Point {
  return placement.kind === 'corner'
    ? pipCornerPosition(placement.corner, layout)
    : clampPipPosition(placement.position, layout);
}

/**
 * Where a released window settles: in a corner when it was dropped within
 * {@link PIP_SNAP_DISTANCE} of that corner's spot, otherwise exactly where it was dropped (kept inside
 * the call area).
 */
export function settlePlacement(position: Point, layout: PipLayout, snap: number = PIP_SNAP_DISTANCE): PipPlacement {
  const dropped = clampPipPosition(position, layout);
  let best: { corner: PipCorner; distance: number } | null = null;
  for (const corner of PIP_CORNERS) {
    const p = pipCornerPosition(corner, layout);
    const dx = Math.abs(p.x - dropped.x);
    const dy = Math.abs(p.y - dropped.y);
    if (dx > snap || dy > snap) continue;
    const distance = dx * dx + dy * dy;
    if (!best || distance < best.distance) best = { corner, distance };
  }
  return best ? { kind: 'corner', corner: best.corner } : { kind: 'free', position: dropped };
}

/** On-screen corner names, the `call.self_view_move` values. */
export type ScreenCorner = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';

/** The on-screen corner nearest to where a window settled (leading / trailing resolved for RTL). */
export function nearestScreenCorner(position: Point, layout: PipLayout): ScreenCorner {
  const corner = nearestPipCorner(position, layout);
  const leading = corner.endsWith('-leading');
  const left = layout.rtl ? !leading : leading;
  return `${corner.startsWith('top-') ? 'top' : 'bottom'}_${left ? 'left' : 'right'}`;
}

/** True when a press moved so little that it is a tap (swap) rather than a drag. */
export function isTapGesture(dx: number, dy: number, slop: number = TAP_SLOP_PX): boolean {
  return Math.abs(dx) < slop && Math.abs(dy) < slop;
}

/**
 * Space to keep clear at the bottom. Bottom corners sit just above the controls while they are shown
 * and just above the bottom safe area while they are hidden. Captions stay on screen either way, so
 * they are always kept clear.
 */
export function pipBottomInset(input: {
  controlsVisible: boolean;
  controlsHeight: number;
  safeAreaBottom: number;
  captionsHeight?: number;
}): number {
  const base = input.controlsVisible ? Math.max(input.controlsHeight, input.safeAreaBottom) : input.safeAreaBottom;
  return base + (input.captionsHeight ?? 0);
}

/** Space to keep clear at the top: the safe area, plus the top strip while it is shown. */
export function pipTopInset(input: { stripVisible: boolean; stripHeight: number; safeAreaTop: number }): number {
  return input.stripVisible ? Math.max(input.stripHeight, input.safeAreaTop) : input.safeAreaTop;
}

// ── The minimized call widget: above the composer / tab bar ──────────────────────────────────────

/** Gap between the widget and the screen sides; the same gap is kept above the composer / tab bar. */
export const WIDGET_MARGIN = 12;
/** Kept clear at the top: the app's top bar and a conversation header (with its call buttons). */
export const WIDGET_TOP_RESERVED = 108;

/**
 * The y the widget must stay above: the top of the highest "floor" (the chat composer, the tab bar)
 * that is on screen, else the bottom of the visible viewport minus its safe area. `floorTops` are the
 * floors' top edges in viewport px; ones above `minFloorFraction` of the viewport are not floors.
 */
export function widgetFloorY(input: {
  floorTops: readonly number[];
  viewportBottom: number;
  safeAreaBottom?: number;
  minFloorFraction?: number;
}): number {
  let floor = input.viewportBottom - (input.safeAreaBottom ?? 0);
  const minTop = input.viewportBottom * (input.minFloorFraction ?? 0.3);
  for (const top of input.floorTops) {
    if (Number.isFinite(top) && top >= minTop && top < floor) floor = top;
  }
  return floor;
}

/**
 * The widget's placement area: the whole viewport width (inside the side safe areas) between the
 * reserved top and the floor, with {@link WIDGET_MARGIN} on every side, so a widget in a bottom
 * corner sits exactly one side margin above the composer / tab bar.
 */
export function widgetLayout(input: {
  viewportWidth: number;
  floorY: number;
  widgetWidth: number;
  widgetHeight: number;
  safeArea?: { top: number; left: number; right: number };
  topReserved?: number;
  rtl?: boolean;
}): PipLayout {
  return {
    stageWidth: input.viewportWidth,
    stageHeight: input.floorY,
    pipWidth: input.widgetWidth,
    pipHeight: input.widgetHeight,
    margin: WIDGET_MARGIN,
    topInset: (input.safeArea?.top ?? 0) + (input.topReserved ?? WIDGET_TOP_RESERVED),
    bottomInset: 0,
    leftInset: input.safeArea?.left ?? 0,
    rightInset: input.safeArea?.right ?? 0,
    rtl: input.rtl,
  };
}

// ── Two small windows on one screen: never in each other's corner, never overlapping ──────────

/** A window's box: top-left position and size. */
export interface Rect extends Point, Size {}

/** True when the two boxes overlap (touching edges do not). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function boxAt(position: Point, layout: PipLayout): Rect {
  return { x: position.x, y: position.y, width: layout.pipWidth, height: layout.pipHeight };
}

/**
 * The spot closest to `position` where the window does not overlap `avoid`: just beside, above or
 * below it, one margin away, kept inside the area. Null when no such spot fits.
 */
function clearOf(position: Point, layout: PipLayout, avoid: Rect): Point | null {
  const gap = layout.margin;
  const candidates: Point[] = [
    { x: avoid.x - gap - layout.pipWidth, y: position.y },
    { x: avoid.x + avoid.width + gap, y: position.y },
    { x: position.x, y: avoid.y - gap - layout.pipHeight },
    { x: position.x, y: avoid.y + avoid.height + gap },
  ];
  let best: Point | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const c of candidates) {
    const p = clampPipPosition(c, layout);
    if (rectsOverlap(boxAt(p, layout), avoid)) continue;
    const distance = (p.x - position.x) ** 2 + (p.y - position.y) ** 2;
    if (distance < bestDistance) {
      best = p;
      bestDistance = distance;
    }
  }
  return best;
}

/** The corner nearest to `position` whose spot does not overlap `avoid`, or null. */
function nearestFreeCorner(position: Point, layout: PipLayout, avoid: Rect): PipCorner | null {
  let best: PipCorner | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const corner of PIP_CORNERS) {
    const p = pipCornerPosition(corner, layout);
    if (rectsOverlap(boxAt(p, layout), avoid)) continue;
    const distance = (p.x - position.x) ** 2 + (p.y - position.y) ** 2;
    if (distance < bestDistance) {
      best = corner;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * {@link settlePlacement} with a second window on screen (§4, §5): a window released over the other
 * one moves to the nearest clear spot beside it, and it never snaps into a corner the other window
 * occupies. Without `avoid` it is exactly {@link settlePlacement}.
 */
export function settlePlacementAvoiding(
  position: Point,
  layout: PipLayout,
  avoid: Rect | null,
  snap: number = PIP_SNAP_DISTANCE
): PipPlacement {
  if (!avoid) return settlePlacement(position, layout, snap);
  let dropped = clampPipPosition(position, layout);
  if (rectsOverlap(boxAt(dropped, layout), avoid)) {
    const beside = clearOf(dropped, layout, avoid);
    if (beside) {
      dropped = beside;
    } else {
      const corner = nearestFreeCorner(dropped, layout, avoid);
      if (corner) return { kind: 'corner', corner };
    }
  }
  let best: { corner: PipCorner; distance: number } | null = null;
  for (const corner of PIP_CORNERS) {
    const p = pipCornerPosition(corner, layout);
    if (rectsOverlap(boxAt(p, layout), avoid)) continue;
    const dx = Math.abs(p.x - dropped.x);
    const dy = Math.abs(p.y - dropped.y);
    if (dx > snap || dy > snap) continue;
    const distance = dx * dx + dy * dy;
    if (!best || distance < best.distance) best = { corner, distance };
  }
  return best ? { kind: 'corner', corner: best.corner } : { kind: 'free', position: dropped };
}

/**
 * Where a window with `placement` is drawn while another window sits at `avoid` (the screen got
 * smaller, or the other window took that corner first): its own spot if that is clear, else the
 * nearest clear corner, else the nearest clear spot beside the other window.
 */
export function placementPositionAvoiding(placement: PipPlacement, layout: PipLayout, avoid: Rect | null): Point {
  const p = placementPosition(placement, layout);
  if (!avoid || !rectsOverlap(boxAt(p, layout), avoid)) return p;
  const corner = nearestFreeCorner(p, layout, avoid);
  if (corner) return pipCornerPosition(corner, layout);
  return clearOf(p, layout, avoid) ?? p;
}

/**
 * Full screen (§4): where each small window starts. My own camera at the TOP-RIGHT; the other
 * person's camera, whenever it is in a small window (a received screen share, or after a swap), at
 * the BOTTOM-LEFT (above the controls while they are shown). Screen corners, the same in RTL.
 */
export function defaultFullScreenCorner(who: BigFeed, rtl = false): PipCorner {
  if (who === 'self') return rtl ? 'top-leading' : 'top-trailing';
  return rtl ? 'bottom-trailing' : 'bottom-leading';
}

// ── The minimized call: two separate boxes, draggable (§5) ─────────────────────────────────────────

/**
 * Minimized, the other person's box starts at the BOTTOM-TRAILING corner (one side margin above the
 * composer / tab bar) and my own box directly ABOVE it, in the same column with the standard gap.
 */
export const MINIMIZED_PEER_DEFAULT: PipPlacement = { kind: 'corner', corner: 'bottom-trailing' };

/**
 * My own box stacked on the other person's box (`anchor`): directly above it, its trailing edge in
 * line (or its leading edge when the box sits on the leading half of the screen), one margin apart.
 * When there is no room above, below it; when there is none below either, beside it. Always inside
 * the area of `layout` (sized for my box).
 */
export function stackedWindowPosition(anchor: Rect, layout: PipLayout): Point {
  const gap = layout.margin;
  const onRightHalf = anchor.x + anchor.width / 2 >= layout.stageWidth / 2;
  const x = onRightHalf ? anchor.x + anchor.width - layout.pipWidth : anchor.x;
  const top = clampPipPosition({ x, y: Number.NEGATIVE_INFINITY }, layout).y;
  const bottom = clampPipPosition({ x, y: Number.POSITIVE_INFINITY }, layout).y;
  const above = anchor.y - gap - layout.pipHeight;
  if (above >= top) return clampPipPosition({ x, y: above }, layout);
  const below = anchor.y + anchor.height + gap;
  if (below <= bottom) return clampPipPosition({ x, y: below }, layout);
  const besideX = onRightHalf ? anchor.x - gap - layout.pipWidth : anchor.x + anchor.width + gap;
  return clampPipPosition({ x: besideX, y: anchor.y + anchor.height - layout.pipHeight }, layout);
}

// ── The visible call area: the main picture is never under the controls or the top strip (§1) ──

/**
 * Space the main picture keeps clear at the top and bottom of the call area (§1): the top strip
 * (name / time, the Minimize button) while it is shown, else the top safe area; the controls bar
 * while it is shown, else the bottom safe area.
 */
export function mainAreaInsets(input: {
  stripVisible: boolean;
  /** Bottom edge of the top strip (and the Minimize button), px from the top of the call area. */
  stripBottom: number;
  safeAreaTop: number;
  controlsVisible: boolean;
  controlsHeight: number;
  safeAreaBottom: number;
}): { top: number; bottom: number } {
  return {
    top: input.stripVisible ? Math.max(input.stripBottom, input.safeAreaTop) : input.safeAreaTop,
    bottom: input.controlsVisible ? Math.max(input.controlsHeight, input.safeAreaBottom) : input.safeAreaBottom,
  };
}

/**
 * Where the main picture (or the side-by-side pair) goes: `content(area)` is its size in an area,
 * centred in the visible area between `insets`. When something else stays on screen there (`avoid`:
 * the "show controls" handle while the bar is hidden) and the centred picture would run under it,
 * the bottom inset grows to clear it. Returns the insets used and the content size.
 */
export function fitVisibleArea(
  stage: Size,
  insets: { top: number; bottom: number },
  content: (area: Size) => Size,
  avoid?: Rect | null
): { top: number; bottom: number; size: Size } {
  const place = (bottom: number) => {
    const area = { width: Math.max(0, stage.width), height: Math.max(0, stage.height - insets.top - bottom) };
    const size = content(area);
    const rect: Rect = {
      x: (area.width - size.width) / 2,
      y: insets.top + (area.height - size.height) / 2,
      width: size.width,
      height: size.height,
    };
    return { top: insets.top, bottom, size, rect };
  };
  const first = place(insets.bottom);
  if (!avoid || avoid.width <= 0 || avoid.height <= 0 || !rectsOverlap(first.rect, avoid)) {
    return { top: first.top, bottom: first.bottom, size: first.size };
  }
  const second = place(Math.max(insets.bottom, stage.height - avoid.y));
  return { top: second.top, bottom: second.bottom, size: second.size };
}

// ── Video shape: whole (aspect-fit), in a window of its own shape ─────────────────────────────────

export interface Size {
  width: number;
  height: number;
}

/**
 * The largest box of `aspect` (width / height) that fits in `width` x `height`: the window a video is
 * shown in, letterboxed in the space it has. Unknown aspect: the whole space.
 */
export function fitRect(aspect: number | null | undefined, width: number, height: number): Size {
  if (!aspect || !(aspect > 0) || width <= 0 || height <= 0) return { width: Math.max(0, width), height: Math.max(0, height) };
  return width / height > aspect ? { width: height * aspect, height } : { width, height: width / aspect };
}

/** Extremes (panoramas, slivers) are shown in a window no thinner than this. */
const PIP_MIN_ASPECT = 9 / 21;

/**
 * The small window's size for a video of `aspect`: its long side is `longSide`, the other follows the
 * video, so a portrait camera gets a portrait window and a landscape one a landscape window. Before
 * the shape is known it is the default portrait 2:3 window.
 */
export function pipSizeForAspect(aspect: number | null | undefined, longSide: number = PIP_HEIGHT): Size {
  if (!aspect || !(aspect > 0)) return { width: Math.round((PIP_WIDTH * longSide) / PIP_HEIGHT), height: longSide };
  const a = clamp(aspect, PIP_MIN_ASPECT, 1 / PIP_MIN_ASPECT);
  return a >= 1 ? { width: longSide, height: Math.round(longSide / a) } : { width: Math.round(longSide * a), height: longSide };
}

/** True when the video's shape changed (e.g. the sender turned the phone): zoom goes back to fit. */
export function aspectShapeChanged(previous: number | null | undefined, next: number | null | undefined): boolean {
  if (!previous || !next) return false;
  return Math.abs(previous - next) / previous > 0.03;
}

/** The video's shape from its element's intrinsic size, or null before the first frame. */
export function videoAspect(videoWidth: number | undefined, videoHeight: number | undefined): number | null {
  return videoWidth && videoHeight && videoWidth > 0 && videoHeight > 0 ? videoWidth / videoHeight : null;
}

// ── Zoom and pan ───────────────────────────────────────────────────────────────────────────────────

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 4;
/** One +/- key press (or button) zooms by this factor. */
export const ZOOM_STEP = 1.25;

/**
 * The viewer's zoom on a video window, applied as `translate(x, y) scale(scale)` around the window's
 * centre. scale 1 with no offset is "fit".
 */
export interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

export const ZOOM_FIT: ZoomState = { scale: 1, x: 0, y: 0 };

/**
 * Scale kept within 1x-4x and the offset clamped to the picture's edges. `base` is the picture at 1x
 * (its fitted window) and `viewport` the area it is shown in while zoomed (the whole call area),
 * both centred on the same point. On each axis the zoomed picture (scale x base):
 *  - larger than the viewport: may move until its edge meets the viewport's edge, never further
 *    (no empty space beyond the frame);
 *  - not larger: stays centred.
 * Without a viewport the picture is clamped to its own window (the zoomed picture always covers it).
 */
export function clampZoom(zoom: ZoomState, base: Size, viewport: Size = base): ZoomState {
  const scale = clamp(Number.isFinite(zoom.scale) ? zoom.scale : 1, ZOOM_MIN, ZOOM_MAX);
  const maxX = Math.max(0, (scale * Math.max(0, base.width) - Math.max(0, viewport.width)) / 2);
  const maxY = Math.max(0, (scale * Math.max(0, base.height) - Math.max(0, viewport.height)) / 2);
  return { scale, x: clamp(zoom.x, -maxX, maxX) || 0, y: clamp(zoom.y, -maxY, maxY) || 0 };
}

/**
 * Zoom by `factor` keeping the point under `focal` (px from the viewport's centre) still, as a pinch
 * or a ctrl+wheel at the pointer does (as far as the clamp allows).
 */
export function zoomAround(zoom: ZoomState, factor: number, focal: Point, base: Size, viewport: Size = base): ZoomState {
  const scale = clamp(zoom.scale * factor, ZOOM_MIN, ZOOM_MAX);
  const k = scale / zoom.scale;
  return clampZoom({ scale, x: focal.x - k * (focal.x - zoom.x), y: focal.y - k * (focal.y - zoom.y) }, base, viewport);
}

/** Move the zoomed picture by (dx, dy), clamped to its edges within the viewport. */
export function panZoom(zoom: ZoomState, dx: number, dy: number, base: Size, viewport: Size = base): ZoomState {
  return clampZoom({ scale: zoom.scale, x: zoom.x + dx, y: zoom.y + dy }, base, viewport);
}

export function isZoomed(zoom: ZoomState): boolean {
  return zoom.scale > ZOOM_MIN + 0.001;
}

// ── A received screen share: side by side on a wide screen ────────────────────────────────────────

/** A stage at least this wide (and wider than tall) has room to show two videos side by side. */
export const WIDE_STAGE_MIN_WIDTH = 768;

/**
 * How a received shared screen is laid out. On a wide screen a PORTRAIT share (a phone's screen) sits
 * side by side with the sharer's camera, each whole in a window of its own shape; a landscape share
 * gets the main area with the camera in the small window. On a phone the share always gets the main
 * area.
 */
export function shareLayoutFor(input: {
  stageWidth: number;
  stageHeight: number;
  shareAspect: number | null;
  peerVideoLive: boolean;
}): 'side-by-side' | 'main' {
  const wide = input.stageWidth >= WIDE_STAGE_MIN_WIDTH && input.stageWidth > input.stageHeight;
  return wide && input.peerVideoLive && input.shareAspect !== null && input.shareAspect < 1 ? 'side-by-side' : 'main';
}

/** The two side-by-side windows: the same height, each of its own shape, both fitting `area`. */
export function sideBySideSizes(area: Size, aspects: [number, number], gap: number): [Size, Size] {
  const [a, b] = aspects.map((x) => (x > 0 ? x : 1)) as [number, number];
  const height = Math.max(0, Math.min(area.height, (area.width - gap) / (a + b)));
  return [
    { width: height * a, height },
    { width: height * b, height },
  ];
}

// ── Self view (my own video) ──────────────────────────────────────────────────────────────────────

/**
 * Whether my own video shows, per call surface (§6): on the full call screen (shown by default) and
 * in the minimized widget (hidden by default). Each choice holds for the rest of the call; a new call
 * starts from these defaults.
 */
export interface SelfViewPrefs {
  full: boolean;
  widget: boolean;
}

export const DEFAULT_SELF_VIEW: Readonly<SelfViewPrefs> = { full: true, widget: false };

/**
 * Whether the other person's camera video shows (§5). ONE setting for the full call screen and the
 * minimized windows alike; shown by default, remembered for the rest of the call, and a new call
 * starts shown. Audio is never affected.
 */
export const DEFAULT_PEER_VIDEO = true;

// ── Swap: which feed is big, which is small ───────────────────────────────────────────────────────

/** Whose video fills the big area. Also the `call.video_swap` telemetry value. */
export type BigFeed = 'peer' | 'self';

export function swapBigFeed(current: BigFeed): BigFeed {
  return current === 'peer' ? 'self' : 'peer';
}

/**
 * Mirror the local preview only for a user-facing camera. Desktop webcams usually report no
 * facingMode; they face the user, so they are mirrored too.
 */
export function shouldMirrorLocal(facingMode: string | undefined | null): boolean {
  return facingMode !== 'environment';
}

export type FeedView<S> =
  | { kind: 'share'; stream: S }
  | { kind: 'video'; who: BigFeed; stream: S; mirrored: boolean }
  /** `hidden`: the peer's video is hidden by the viewer (§5), not missing. */
  | { kind: 'placeholder'; who: BigFeed; hidden?: true };

export interface FeedAssignment<S> {
  main: FeedView<S>;
  /** The small (movable, swappable) window, or null when nothing shows there (my video is hidden). */
  pip: FeedView<S> | null;
  /**
   * While a shared screen is viewed: the other person's camera in a small window of its own (§2),
   * next to mine. Their placeholder when their video is hidden or not arriving.
   */
  peerPip?: FeedView<S>;
  /** The sharer's camera beside a portrait shared screen (wide screens only). */
  side?: FeedView<S>;
}

/**
 * Decide what the big area and the small window show. Only the stream each view renders changes on
 * a swap; mirroring follows the feed (my user-facing camera is mirrored wherever it shows, the peer
 * and a shared screen never are).
 *
 * Self view off (§6): my video is not shown anywhere and the peer stays big.
 * Peer video off (§5): the peer's feed is their placeholder (name / initial) wherever it would show.
 * A viewed shared screen owns the big area and BOTH cameras stay on screen (§2): mine in the small
 * window and theirs in a small window of its own (or beside a portrait share on a wide screen).
 */
export function assignFeeds<S>(input: {
  bigFeed: BigFeed;
  localStream: S | null;
  remoteStream: S | null;
  screenStream: S | null;
  /** My camera is on and the local stream carries video. */
  localVideoOn: boolean;
  /** The peer's camera track is actually receiving frames. */
  remoteVideoLive: boolean;
  localMirrored: boolean;
  /** My own video is shown (the self-view toggle). Default true. */
  selfViewVisible?: boolean;
  /** The other person's camera video is shown (the peer-video toggle, §5). Default true. */
  peerVideoVisible?: boolean;
  /** {@link shareLayoutFor}'s choice while a share is viewed. Default 'main'. */
  shareLayout?: 'side-by-side' | 'main';
}): FeedAssignment<S> {
  const selfVisible = input.selfViewVisible !== false;
  const peerVisible = input.peerVideoVisible !== false;
  const self: FeedView<S> =
    input.localVideoOn && input.localStream
      ? { kind: 'video', who: 'self', stream: input.localStream, mirrored: input.localMirrored }
      : { kind: 'placeholder', who: 'self' };
  const peer: FeedView<S> = !peerVisible
    ? { kind: 'placeholder', who: 'peer', hidden: true }
    : input.remoteVideoLive && input.remoteStream
      ? { kind: 'video', who: 'peer', stream: input.remoteStream, mirrored: false }
      : { kind: 'placeholder', who: 'peer' };
  const mine = selfVisible ? self : null;
  if (input.screenStream) {
    const share: FeedView<S> = { kind: 'share', stream: input.screenStream };
    if (peer.kind === 'video' && input.shareLayout === 'side-by-side') return { main: share, side: peer, pip: mine };
    return { main: share, pip: mine, peerPip: peer };
  }
  const big = selfVisible ? input.bigFeed : 'peer';
  return big === 'peer' ? { main: peer, pip: mine } : { main: self, pip: peer };
}

// ── Controls auto-hide ────────────────────────────────────────────────────────────────────────────

/** Controls hide after this long without interaction. */
export const CONTROLS_AUTO_HIDE_MS = 4000;

export interface ControlsAutoHideContext {
  isVideo: boolean;
  state: CallSessionState;
  /** The peer's video is showing (receiving frames). */
  peerVideoShowing: boolean;
  screenShareState: ScreenShareState;
  /** An incoming screen-share request dialog is open. */
  screenRequestOpen: boolean;
  /** Keyboard focus (or an open caption-language menu) is inside the controls. */
  focusWithinControls: boolean;
  /** A screen reader is known to be running. Browsers cannot report this, so web passes false. */
  screenReaderActive?: boolean;
}

/**
 * Controls may auto-hide (and be tap-toggled) only on a connected video call with the peer's video
 * showing, and never while a screen share is being requested / sent / viewed, a share request is
 * open, focus or a menu is inside the controls, a screen reader is running, or the call has ended.
 * In every other state the controls are pinned visible.
 */
export function controlsMayAutoHide(ctx: ControlsAutoHideContext): boolean {
  return (
    ctx.isVideo &&
    ctx.state === 'connected' &&
    ctx.peerVideoShowing &&
    ctx.screenShareState === 'none' &&
    !ctx.screenRequestOpen &&
    !ctx.focusWithinControls &&
    !ctx.screenReaderActive
  );
}

/** Injectable timer (tests pass a fake). */
export interface ControlsTimer {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const browserControlsTimer: ControlsTimer = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Show / hide state of the call controls. While auto-hide is allowed, the controls hide after
 * {@link CONTROLS_AUTO_HIDE_MS} without activity; activity re-arms the timer; a tap toggles them.
 * When auto-hide stops being allowed the controls are shown and stay shown.
 */
export class ControlsVisibilityController {
  private visible = true;
  private allowed = false;
  private handle: unknown = null;
  private readonly timer: ControlsTimer;
  private readonly delayMs: number;
  private readonly onChange: (visible: boolean) => void;

  constructor(opts: { onChange: (visible: boolean) => void; timer?: ControlsTimer; delayMs?: number }) {
    this.onChange = opts.onChange;
    this.timer = opts.timer ?? browserControlsTimer;
    this.delayMs = opts.delayMs ?? CONTROLS_AUTO_HIDE_MS;
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Feed the latest {@link controlsMayAutoHide} result. */
  setAllowed(allowed: boolean): void {
    this.allowed = allowed;
    if (!allowed) {
      this.disarm();
      this.setVisible(true);
      return;
    }
    if (this.visible) this.arm();
  }

  /** Pointer / keyboard activity: keeps shown controls up for another full delay. */
  activity(): void {
    if (this.allowed && this.visible) this.arm();
  }

  /** Show the controls without a tap (keyboard use). */
  reveal(): void {
    this.setVisible(true);
    if (this.allowed) this.arm();
  }

  /**
   * A user tap on the big video. Returns the new state for telemetry, or null when the controls are
   * pinned (nothing toggled, nothing to track).
   */
  toggle(): 'shown' | 'hidden' | null {
    if (!this.allowed) return null;
    if (this.visible) {
      this.disarm();
      this.setVisible(false);
      return 'hidden';
    }
    this.setVisible(true);
    this.arm();
    return 'shown';
  }

  dispose(): void {
    this.disarm();
  }

  private arm(): void {
    this.disarm();
    this.handle = this.timer.set(() => {
      this.handle = null;
      if (this.allowed) this.setVisible(false);
    }, this.delayMs);
  }

  private disarm(): void {
    if (this.handle !== null) this.timer.clear(this.handle);
    this.handle = null;
  }

  private setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.onChange(visible);
  }
}
