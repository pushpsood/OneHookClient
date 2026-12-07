import { describe, expect, it } from 'vitest';
import {
  ControlsVisibilityController,
  WINDOW_SCALE_MAX,
  WIDGET_MARGIN,
  clampWindowScale,
  controlsMayToggle,
  handleDragScale,
  maxWindowScale,
  overlapsAny,
  placementPosition,
  placementPositionAvoiding,
  rectsOverlap,
  resizeAnchor,
  resizeAround,
  scaledWindowSize,
  settlePlacementAvoiding,
  settleResizedWindow,
  stackedRowPositions,
  pipCornerPosition,
  widgetLayout,
  windowRoom,
  type ControlsTimer,
  type PipLayout,
  type Rect,
} from '../lib/call-video-layout';
import { UI_ELEMENTS, UiElement } from '../lib/analytics/generated/telemetryCatalog';

/**
 * Round 4 of the video-call layout, pure logic (no DOM): the minimized camera row during a received
 * screen share (§1), resizable floating windows (§2), several windows avoiding each other, and the
 * tap-to-toggle rule for the controls in every combination (§4).
 */

/** The minimized area on a 1024 px wide screen with the composer's top at y = 600. */
const AREA: Omit<PipLayout, 'pipWidth' | 'pipHeight'> = (() => {
  const { pipWidth: _w, pipHeight: _h, ...rest } = widgetLayout({ viewportWidth: 1024, floorY: 600, widgetWidth: 0, widgetHeight: 0 });
  void _w;
  void _h;
  return rest;
})();
/** The primary box (240 x 200) in its default bottom-trailing corner: (772, 388). */
const PRIMARY: Rect = { x: 1024 - 12 - 240, y: 600 - 12 - 200, width: 240, height: 200 };
const PORTRAIT = { width: 80, height: 120 };

describe('minimized during a received screen share: the camera row (§1)', () => {
  it('stacks both camera boxes together directly above the primary box, theirs leading, mine trailing', () => {
    const [theirs, mine] = stackedRowPositions(PRIMARY, [PORTRAIT, PORTRAIT], AREA);
    // Row 80 + 12 + 80 = 172 wide, trailing edge in line with the primary box, one gap above it.
    expect(theirs).toEqual({ x: 1012 - 172, y: 388 - 12 - 120 });
    expect(mine).toEqual({ x: 1012 - 80, y: 256 });
    expect(mine.x - (theirs.x + 80)).toBe(WIDGET_MARGIN); // side by side, one margin apart
    const boxes = [PRIMARY, { ...theirs, ...PORTRAIT }, { ...mine, ...PORTRAIT }];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(rectsOverlap(boxes[i], boxes[j])).toBe(false);
  });

  it('one box left in the row sits alone above the primary box (the normal minimized layout)', () => {
    expect(stackedRowPositions(PRIMARY, [PORTRAIT], AREA)).toEqual([{ x: 932, y: 256 }]);
  });

  it('boxes of different shapes rest on the primary box (bottom-aligned above it)', () => {
    const landscape = { width: 120, height: 80 };
    const [theirs, mine] = stackedRowPositions(PRIMARY, [landscape, PORTRAIT], AREA);
    expect(theirs).toEqual({ x: 1012 - 212, y: 376 - 80 });
    expect(mine).toEqual({ x: 932, y: 256 });
  });

  it('flips the order in RTL and goes below the primary box when there is no room above', () => {
    const [theirs, mine] = stackedRowPositions(PRIMARY, [PORTRAIT, PORTRAIT], { ...AREA, rtl: true });
    expect(mine).toEqual({ x: 840, y: 256 });
    expect(theirs).toEqual({ x: 932, y: 256 });
    const top: Rect = { ...PRIMARY, y: 120 };
    const below = stackedRowPositions(top, [PORTRAIT, PORTRAIT], AREA);
    expect(below.map((p) => p.y)).toEqual([120 + 200 + 12, 120 + 200 + 12]); // top-aligned below it
  });
});

describe('several windows avoid each other', () => {
  const layout: PipLayout = { ...AREA, pipWidth: 80, pipHeight: 120 };
  it('a box released over one of two other boxes settles clear of both', () => {
    const a: Rect = { x: 500, y: 200, width: 80, height: 120 };
    const b: Rect = { x: 592, y: 200, width: 80, height: 120 };
    const settled = settlePlacementAvoiding({ x: 510, y: 210 }, layout, [a, b]);
    const p = placementPosition(settled, layout);
    expect(overlapsAny({ ...p, width: 80, height: 120 }, [a, b])).toBe(false);
  });
  it('never snaps into a corner another box occupies, and gives way when drawn over one', () => {
    const corner = pipCornerPosition('bottom-trailing', layout);
    const other: Rect = { ...corner, width: 80, height: 120 };
    const settled = settlePlacementAvoiding({ x: corner.x - 10, y: corner.y - 10 }, layout, [other, PRIMARY]);
    expect(settled).not.toEqual({ kind: 'corner', corner: 'bottom-trailing' });
    const drawn = placementPositionAvoiding({ kind: 'corner', corner: 'bottom-trailing' }, layout, [other]);
    expect(rectsOverlap({ ...drawn, width: 80, height: 120 }, other)).toBe(false);
  });
});

describe('resizable floating windows (§2)', () => {
  // The full call screen, 1024 x 768, no bars: room 1000 x 744.
  const FULL: Omit<PipLayout, 'pipWidth' | 'pipHeight'> = { stageWidth: 1024, stageHeight: 768, margin: 12, topInset: 0, bottomInset: 0 };
  const BASE = { width: 120, height: 180 };

  it('the default is the smallest size; at most 2.5x, and never more than the visible area minus margins', () => {
    expect(windowRoom(FULL)).toEqual({ width: 1000, height: 744 });
    expect(maxWindowScale(BASE, windowRoom(FULL))).toBe(WINDOW_SCALE_MAX);
    expect(clampWindowScale(0.4, BASE, windowRoom(FULL))).toBe(1);
    expect(clampWindowScale(9, BASE, windowRoom(FULL))).toBe(2.5);
    // A phone in landscape: 640 x 360, controls 80 high: room 616 x 256 → 256 / 180.
    const phone = windowRoom({ stageWidth: 640, stageHeight: 360, margin: 12, topInset: 0, bottomInset: 80 });
    expect(maxWindowScale(BASE, phone)).toBeCloseTo(256 / 180, 6);
    // Smaller than the default would need: the default still shows.
    expect(maxWindowScale(BASE, { width: 50, height: 50 })).toBe(1);
    // The minimized box: its controls (chrome) keep their size and count against the room.
    expect(maxWindowScale({ width: 288, height: 162 }, { width: 1000, height: 468 }, { width: 0, height: 38 })).toBe(2.5);
    expect(maxWindowScale({ width: 288, height: 162 }, { width: 1000, height: 300 }, { width: 0, height: 38 })).toBeCloseTo(262 / 162, 6);
  });

  it('keeps the window shape (its video aspect) at every scale', () => {
    const size = scaledWindowSize(BASE, 2);
    expect(size).toEqual({ width: 240, height: 360 });
    expect(size.width / size.height).toBeCloseTo(BASE.width / BASE.height, 6);
    expect(scaledWindowSize({ width: 288, height: 162 }, 1.5, { width: 0, height: 38 }, 256)).toEqual({ width: 432, height: 281 });
    expect(scaledWindowSize({ width: 200, height: 112 }, 1, { width: 0, height: 38 }, 256)).toEqual({ width: 256, height: 150 });
  });

  it('a window grows away from the screen corner it sits nearest to', () => {
    const topRight: Rect = { x: 892, y: 12, width: 120, height: 180 };
    expect(resizeAnchor(topRight, FULL)).toEqual({ right: true, bottom: false });
    expect(resizeAround(topRight, { width: 240, height: 360 }, { right: true, bottom: false })).toEqual({ x: 772, y: 12 });
    const bottomLeft: Rect = { x: 12, y: 576, width: 120, height: 180 };
    expect(resizeAnchor(bottomLeft, FULL)).toEqual({ right: false, bottom: true });
    expect(resizeAround(bottomLeft, { width: 240, height: 360 }, { right: false, bottom: true })).toEqual({ x: 12, y: 396 });
  });

  it('dragging the handle away from the anchor grows it, towards it shrinks it (diagonal projection)', () => {
    const anchor = { right: true, bottom: false }; // handle at the bottom-left
    expect(handleDragScale(1, BASE, anchor, -60, 90)).toBeCloseTo(1.5, 6);
    expect(handleDragScale(2, BASE, anchor, 60, -90)).toBeCloseTo(1.5, 6);
    expect(handleDragScale(1, BASE, { right: false, bottom: false }, 60, 90)).toBeCloseTo(1.5, 6);
  });

  it('settles a resized corner window in its corner, re-clamped to the room', () => {
    const r = settleResizedWindow({
      scale: 9,
      base: BASE,
      area: FULL,
      avoid: null,
      positionAt: (_size, layout) => pipCornerPosition('top-trailing', layout),
    });
    expect(r).toEqual({ scale: 2.5, position: { x: 1024 - 12 - 300, y: 12 }, size: { width: 300, height: 450 }, settled: null });
  });

  it('a resize that would overlap another window settles clear of it; with no clear spot it shrinks', () => {
    const other: Rect = { x: 700, y: 300, width: 120, height: 180 };
    const start: Rect = { x: 892, y: 12, width: 120, height: 180 };
    const r = settleResizedWindow({
      scale: 2.5,
      base: BASE,
      area: FULL,
      avoid: other,
      positionAt: (size) => resizeAround(start, size, { right: true, bottom: false }),
    });
    expect(r.size).toEqual({ width: 300, height: 450 });
    expect(rectsOverlap({ ...r.position, ...r.size }, other)).toBe(false);
    expect(r.settled).not.toBeNull();

    // A tiny screen fully taken by another window: it gives up size, down to the default.
    const tiny: Omit<PipLayout, 'pipWidth' | 'pipHeight'> = { stageWidth: 300, stageHeight: 420, margin: 12, topInset: 0, bottomInset: 0 };
    const blocker: Rect = { x: 12, y: 12, width: 140, height: 200 };
    const shrunk = settleResizedWindow({
      scale: 2,
      base: { width: 100, height: 150 },
      area: tiny,
      avoid: blocker,
      positionAt: (_s, layout) => pipCornerPosition('top-leading', layout),
    });
    expect(shrunk.scale).toBeLessThan(2);
    expect(rectsOverlap({ ...shrunk.position, ...shrunk.size }, blocker)).toBe(false);
  });

  it('call.window_resize is a gesture reported with which window: self | peer | screen', () => {
    expect(UI_ELEMENTS[UiElement.CALL_WINDOW_RESIZE].kind).toBe('gesture');
    expect(UI_ELEMENTS[UiElement.CALL_WINDOW_RESIZE].values).toEqual(['self', 'peer', 'screen']);
  });
});

describe('tap to toggle the controls in every combination (§4)', () => {
  it('is allowed on every connected video call, pinned only by a share request / screen reader / not connected', () => {
    const base = { isVideo: true, state: 'connected' as const, screenRequestOpen: false, screenReaderActive: false };
    expect(controlsMayToggle(base)).toBe(true);
    expect(controlsMayToggle({ ...base, isVideo: false })).toBe(false);
    expect(controlsMayToggle({ ...base, state: 'ringing' })).toBe(false);
    expect(controlsMayToggle({ ...base, screenRequestOpen: true })).toBe(false);
    expect(controlsMayToggle({ ...base, screenReaderActive: true })).toBe(false);
  });

  function manualTimer() {
    const pending = new Set<() => void>();
    const timer: ControlsTimer = {
      set: (fn) => {
        pending.add(fn);
        return fn;
      },
      clear: (h) => pending.delete(h as () => void),
    };
    return { timer, fire: () => [...pending].forEach((fn) => (pending.delete(fn), fn())), count: () => pending.size };
  }

  it('toggles without auto-hiding while auto-hide is off (e.g. during a screen share)', () => {
    const t = manualTimer();
    const seen: boolean[] = [];
    const c = new ControlsVisibilityController({ timer: t.timer, onChange: (v) => seen.push(v) });
    c.setAllowed(false, true);
    expect(c.isVisible()).toBe(true);
    expect(t.count()).toBe(0); // no auto-hide timer
    expect(c.toggle()).toBe('hidden');
    expect(c.toggle()).toBe('shown');
    expect(t.count()).toBe(0); // shown again, still no timer
    expect(seen).toEqual([false, true]);
  });

  it('auto-hide stopping keeps the user\'s choice; tapping stopping shows and pins them', () => {
    const t = manualTimer();
    const c = new ControlsVisibilityController({ timer: t.timer, onChange: () => undefined });
    c.setAllowed(true, true);
    expect(t.count()).toBe(1);
    c.toggle(); // hidden
    c.setAllowed(false, true); // e.g. a share starts: no timer, still hidden
    expect(c.isVisible()).toBe(false);
    expect(t.count()).toBe(0);
    c.setAllowed(false, false); // a share request arrives: shown, pinned
    expect(c.isVisible()).toBe(true);
    expect(c.toggle()).toBeNull();
  });
});
