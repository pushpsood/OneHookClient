import { describe, expect, it } from 'vitest';
import {
  CONTROLS_AUTO_HIDE_MS,
  ControlsVisibilityController,
  DEFAULT_PEER_VIDEO,
  DEFAULT_PIP_CORNER,
  PIP_CORNERS,
  PIP_HEIGHT,
  PIP_MARGIN,
  PIP_SNAP_DISTANCE,
  PIP_WIDTH,
  WIDGET_MARGIN,
  ZOOM_FIT,
  ZOOM_MAX,
  aspectShapeChanged,
  assignFeeds,
  clampPipPosition,
  clampZoom,
  fitRect,
  isZoomed,
  MINIMIZED_PEER_DEFAULT,
  defaultFullScreenCorner,
  fitVisibleArea,
  mainAreaInsets,
  placementPositionAvoiding,
  rectsOverlap,
  settlePlacementAvoiding,
  stackedWindowPosition,
  nearestScreenCorner,
  panZoom,
  pipSizeForAspect,
  placementPosition,
  settlePlacement,
  shareLayoutFor,
  sideBySideSizes,
  widgetFloorY,
  widgetLayout,
  zoomAround,
  controlsMayAutoHide,
  isTapGesture,
  nearestPipCorner,
  pipBottomInset,
  pipCornerPosition,
  pipTopInset,
  shouldMirrorLocal,
  swapBigFeed,
  type ControlsAutoHideContext,
  type ControlsTimer,
  type PipCorner,
  type PipLayout,
} from '../lib/call-video-layout';
import { UI_ELEMENTS, UiElement } from '../lib/analytics/generated/telemetryCatalog';

/**
 * Pure logic behind the video-call layout (InCallScreen): small-window corners and snapping at
 * several phone widths, the swap assignment (renderers only, never media), and the controls
 * auto-hide rules + timer. No DOM.
 */

const SAFE_TOP = 47;
const SAFE_BOTTOM = 34;
const STRIP_HEIGHT = 120; // safe area + name + duration
const CONTROLS_HEIGHT = 90; // compact bar incl. bottom safe area

function layoutFor(width: number, height: number, controlsVisible: boolean, rtl = false): PipLayout {
  return {
    stageWidth: width,
    stageHeight: height,
    pipWidth: PIP_WIDTH,
    pipHeight: PIP_HEIGHT,
    margin: PIP_MARGIN,
    topInset: pipTopInset({ stripVisible: controlsVisible, stripHeight: STRIP_HEIGHT, safeAreaTop: SAFE_TOP }),
    bottomInset: pipBottomInset({
      controlsVisible,
      controlsHeight: CONTROLS_HEIGHT,
      safeAreaBottom: SAFE_BOTTOM,
    }),
    rtl,
  };
}

// iPhone SE (1st gen) / iPhone 8-ish / Pro Max-ish CSS viewports.
const VIEWPORTS: ReadonlyArray<[number, number]> = [
  [320, 568],
  [375, 667],
  [430, 932],
];

describe('small window corners', () => {
  it('defaults to top-trailing at about 100x150', () => {
    expect(DEFAULT_PIP_CORNER).toBe('top-trailing');
    expect([PIP_WIDTH, PIP_HEIGHT]).toEqual([100, 150]);
    expect(PIP_CORNERS).toHaveLength(4);
  });

  describe.each(VIEWPORTS)('at %ipx x %ipx', (width, height) => {
    it.each([true, false])('every corner stays fully on screen (controls visible: %s)', (visible) => {
      const layout = layoutFor(width, height, visible);
      for (const corner of PIP_CORNERS) {
        const p = pipCornerPosition(corner, layout);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.x + PIP_WIDTH).toBeLessThanOrEqual(width);
        expect(p.y + PIP_HEIGHT).toBeLessThanOrEqual(height);
      }
    });

    it('places leading on the left and trailing on the right (LTR)', () => {
      const layout = layoutFor(width, height, true);
      expect(pipCornerPosition('top-leading', layout).x).toBe(PIP_MARGIN);
      expect(pipCornerPosition('top-trailing', layout).x).toBe(width - PIP_MARGIN - PIP_WIDTH);
    });

    it('top corners sit just below the top strip, or the safe area when it is hidden', () => {
      expect(pipCornerPosition('top-trailing', layoutFor(width, height, true)).y).toBe(STRIP_HEIGHT + PIP_MARGIN);
      expect(pipCornerPosition('top-leading', layoutFor(width, height, false)).y).toBe(SAFE_TOP + PIP_MARGIN);
    });

    it('bottom corners sit just above the controls, and move down when the controls hide', () => {
      const shown = pipCornerPosition('bottom-trailing', layoutFor(width, height, true));
      const hidden = pipCornerPosition('bottom-trailing', layoutFor(width, height, false));
      // Bottom edge of the window is a margin above the top of the controls bar.
      expect(shown.y + PIP_HEIGHT).toBe(height - CONTROLS_HEIGHT - PIP_MARGIN);
      // Controls hidden: just above the bottom safe area.
      expect(hidden.y + PIP_HEIGHT).toBe(height - SAFE_BOTTOM - PIP_MARGIN);
      expect(hidden.y).toBeGreaterThan(shown.y);
      expect(hidden.x).toBe(shown.x);
    });

    it.each(PIP_CORNERS)('snaps a release near %s to that corner', (corner: PipCorner) => {
      const layout = layoutFor(width, height, true);
      const target = pipCornerPosition(corner, layout);
      const nudgedX = corner.endsWith('leading') ? target.x + 30 : target.x - 30;
      const nudgedY = corner.startsWith('top') ? target.y + 40 : target.y - 40;
      expect(nearestPipCorner({ x: nudgedX, y: nudgedY }, layout)).toBe(corner);
    });

    it('snaps by quadrant: just past the middle goes to the far side', () => {
      const layout = layoutFor(width, height, true);
      const midX = (width - PIP_WIDTH) / 2;
      const midY = (STRIP_HEIGHT + PIP_MARGIN + (height - CONTROLS_HEIGHT - PIP_MARGIN - PIP_HEIGHT)) / 2;
      expect(nearestPipCorner({ x: midX + 5, y: midY + 5 }, layout)).toBe('bottom-trailing');
      expect(nearestPipCorner({ x: midX - 5, y: midY - 5 }, layout)).toBe('top-leading');
    });

    it('a drag can never leave the screen or cover the controls', () => {
      const layout = layoutFor(width, height, true);
      const far = clampPipPosition({ x: 10_000, y: 10_000 }, layout);
      expect(far).toEqual(pipCornerPosition('bottom-trailing', layout));
      const negative = clampPipPosition({ x: -500, y: -500 }, layout);
      expect(negative).toEqual(pipCornerPosition('top-leading', layout));
    });
  });

  it('mirrors leading / trailing in RTL', () => {
    const layout = layoutFor(375, 667, true, true);
    expect(pipCornerPosition('top-leading', layout).x).toBe(375 - PIP_MARGIN - PIP_WIDTH);
    expect(pipCornerPosition('top-trailing', layout).x).toBe(PIP_MARGIN);
    expect(nearestPipCorner({ x: 0, y: 0 }, layout)).toBe('top-trailing');
  });

  it('collapses onto the screen when the stage is too short for the insets', () => {
    const layout = layoutFor(320, 260, true);
    for (const corner of PIP_CORNERS) {
      const p = pipCornerPosition(corner, layout);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y + PIP_HEIGHT).toBeLessThanOrEqual(260);
    }
  });

  it('keeps captions clear of the bottom corners', () => {
    expect(pipBottomInset({ controlsVisible: true, controlsHeight: 90, safeAreaBottom: 34, captionsHeight: 60 })).toBe(150);
    expect(pipBottomInset({ controlsVisible: false, controlsHeight: 90, safeAreaBottom: 34, captionsHeight: 60 })).toBe(94);
  });

  it('a small movement is a tap (swap); a real drag is not', () => {
    expect(isTapGesture(0, 0)).toBe(true);
    expect(isTapGesture(5, -5)).toBe(true);
    expect(isTapGesture(12, 0)).toBe(false);
    expect(isTapGesture(0, -30)).toBe(false);
  });
});

describe('swap', () => {
  /** A stream that records ANY access: proves the assignment never touches media. */
  const touched: string[] = [];
  const untouchable = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, prop) => {
          touched.push(`${name}.${String(prop)}`);
          return undefined;
        },
      }
    );
  const local = untouchable('local');
  const remote = untouchable('remote');
  const share = untouchable('share');

  const base = {
    localStream: local,
    remoteStream: remote,
    screenStream: null,
    localVideoOn: true,
    remoteVideoLive: true,
    localMirrored: true,
  };

  it('toggles between peer and self (the call.video_swap value)', () => {
    expect(swapBigFeed('peer')).toBe('self');
    expect(swapBigFeed('self')).toBe('peer');
    expect(UI_ELEMENTS[UiElement.CALL_VIDEO_SWAP].values).toEqual(['peer', 'self']);
  });

  it('moves the same streams between the big area and the small window, untouched', () => {
    touched.length = 0;
    const before = assignFeeds({ ...base, bigFeed: 'peer' });
    const after = assignFeeds({ ...base, bigFeed: swapBigFeed('peer') });
    // No property of any stream (tracks, enabled, stop…) was read or changed by the swap.
    expect(touched).toEqual([]);
    // Identity, not copies: the very same MediaStream objects are re-pointed.
    expect(before.main.kind === 'video' && before.main.stream).toBe(remote);
    expect(before.pip.kind === 'video' && before.pip.stream).toBe(local);
    expect(after.main.kind === 'video' && after.main.stream).toBe(local);
    expect(after.pip.kind === 'video' && after.pip.stream).toBe(remote);
    expect(before).toEqual({
      main: { kind: 'video', who: 'peer', stream: remote, mirrored: false },
      pip: { kind: 'video', who: 'self', stream: local, mirrored: true },
    });
    expect(after).toEqual({
      main: { kind: 'video', who: 'self', stream: local, mirrored: true },
      pip: { kind: 'video', who: 'peer', stream: remote, mirrored: false },
    });
  });

  it('mirroring follows my feed; the peer is never mirrored', () => {
    const unmirrored = assignFeeds({ ...base, bigFeed: 'self', localMirrored: false });
    expect(unmirrored.main).toMatchObject({ who: 'self', mirrored: false });
    expect(shouldMirrorLocal('user')).toBe(true);
    expect(shouldMirrorLocal(undefined)).toBe(true); // desktop webcams report no facingMode
    expect(shouldMirrorLocal('environment')).toBe(false);
  });

  it('shows placeholders when a camera is off or the peer video has not arrived', () => {
    const noPeer = assignFeeds({ ...base, bigFeed: 'self', remoteVideoLive: false });
    expect(noPeer.pip).toEqual({ kind: 'placeholder', who: 'peer' });
    const camOff = assignFeeds({ ...base, bigFeed: 'peer', localVideoOn: false });
    expect(camOff.pip).toEqual({ kind: 'placeholder', who: 'self' });
    const ringing = assignFeeds({ ...base, bigFeed: 'peer', remoteStream: null, remoteVideoLive: false });
    expect(ringing).toEqual({
      main: { kind: 'placeholder', who: 'peer' },
      pip: { kind: 'video', who: 'self', stream: local, mirrored: true },
    });
  });

  it('a viewed shared screen owns the big area and BOTH cameras stay, each in its own small window (§2)', () => {
    const viewing = assignFeeds({ ...base, bigFeed: 'self', screenStream: share });
    expect(viewing.main).toEqual({ kind: 'share', stream: share });
    expect(viewing.pip).toEqual({ kind: 'video', who: 'self', stream: local, mirrored: true });
    expect(viewing.peerPip).toEqual({ kind: 'video', who: 'peer', stream: remote, mirrored: false });
    expect(viewing.side).toBeUndefined();
    // Their camera not arriving: their window shows their placeholder; mine stays.
    const noCamera = assignFeeds({ ...base, bigFeed: 'peer', screenStream: share, remoteVideoLive: false });
    expect(noCamera.pip).toMatchObject({ kind: 'video', who: 'self' });
    expect(noCamera.peerPip).toEqual({ kind: 'placeholder', who: 'peer' });
    // The hide toggles are respected: my window goes; their window shows their name instead.
    const hidden = assignFeeds({ ...base, bigFeed: 'peer', screenStream: share, selfViewVisible: false, peerVideoVisible: false });
    expect(hidden.pip).toBeNull();
    expect(hidden.peerPip).toEqual({ kind: 'placeholder', who: 'peer', hidden: true });
  });

  it('peer video hidden (§5): their placeholder wherever their video would be; my video unaffected', () => {
    expect(DEFAULT_PEER_VIDEO).toBe(true);
    const big = assignFeeds({ ...base, bigFeed: 'peer', peerVideoVisible: false });
    expect(big.main).toEqual({ kind: 'placeholder', who: 'peer', hidden: true });
    expect(big.pip).toEqual({ kind: 'video', who: 'self', stream: local, mirrored: true });
    const swapped = assignFeeds({ ...base, bigFeed: 'self', peerVideoVisible: false });
    expect(swapped.main).toMatchObject({ kind: 'video', who: 'self' });
    expect(swapped.pip).toEqual({ kind: 'placeholder', who: 'peer', hidden: true });
    // A hidden camera is never put beside a portrait share.
    expect(shareLayoutFor({ stageWidth: 1440, stageHeight: 900, shareAspect: 9 / 19.5, peerVideoLive: false })).toBe('main');
  });

  it('side by side: the share and the sharer\'s camera, with me in the small window', () => {
    const viewing = assignFeeds({ ...base, bigFeed: 'peer', screenStream: share, shareLayout: 'side-by-side' });
    expect(viewing.main).toEqual({ kind: 'share', stream: share });
    expect(viewing.side).toMatchObject({ kind: 'video', who: 'peer' });
    expect(viewing.pip).toMatchObject({ kind: 'video', who: 'self' });
  });

  it('self view off: my video shows nowhere and the peer stays big', () => {
    const off = assignFeeds({ ...base, bigFeed: 'self', selfViewVisible: false });
    expect(off.main).toMatchObject({ kind: 'video', who: 'peer' });
    expect(off.pip).toBeNull();
    const sharing = assignFeeds({ ...base, bigFeed: 'peer', screenStream: share, shareLayout: 'side-by-side', selfViewVisible: false });
    expect(sharing.pip).toBeNull();
  });
});

describe('free placement with corner snapping (own video and the call widget)', () => {
  const layout = layoutFor(375, 667, true);

  it('stays where it is dropped when no corner is near', () => {
    const dropped = { x: 140, y: 300 };
    const settled = settlePlacement(dropped, layout);
    expect(settled).toEqual({ kind: 'free', position: dropped });
    expect(placementPosition(settled, layout)).toEqual(dropped);
  });

  it.each(PIP_CORNERS)('snaps to %s when released within 48 px of it', (corner: PipCorner) => {
    const spot = pipCornerPosition(corner, layout);
    const inward = (n: number) => ({
      x: corner.endsWith('leading') ? spot.x + n : spot.x - n,
      y: corner.startsWith('top') ? spot.y + n : spot.y - n,
    });
    expect(PIP_SNAP_DISTANCE).toBe(48);
    expect(settlePlacement(inward(48), layout)).toEqual({ kind: 'corner', corner });
    expect(settlePlacement(inward(49), layout).kind).toBe('free');
  });

  it('a free spot is kept inside the area when the area shrinks', () => {
    const free = settlePlacement({ x: 200, y: 400 }, layout);
    const smaller = layoutFor(320, 480, true);
    const p = placementPosition(free, smaller);
    expect(p).toEqual(clampPipPosition({ x: 200, y: 400 }, smaller));
  });

  it('reports the on-screen corner nearest to where it settled (call.self_view_move values)', () => {
    expect(UI_ELEMENTS[UiElement.CALL_SELF_VIEW_MOVE].values).toEqual(['top_left', 'top_right', 'bottom_left', 'bottom_right']);
    expect(nearestScreenCorner({ x: 0, y: 0 }, layout)).toBe('top_left');
    expect(nearestScreenCorner({ x: 1000, y: 1000 }, layout)).toBe('bottom_right');
    // RTL: leading is on the right, but the value names the screen corner.
    expect(nearestScreenCorner({ x: 0, y: 0 }, layoutFor(375, 667, true, true))).toBe('top_left');
  });

  describe('minimized (§5): two separate boxes, mine stacked directly above theirs', () => {
    const area = (floorY: number, size: { width: number; height: number }) =>
      widgetLayout({ viewportWidth: 390, floorY, widgetWidth: size.width, widgetHeight: size.height, safeArea: { top: 47, left: 0, right: 0 } });

    it("the other person's box starts at the bottom-trailing corner, one side margin above the composer / tab bar", () => {
      expect(MINIMIZED_PEER_DEFAULT).toEqual({ kind: 'corner', corner: 'bottom-trailing' });
      for (const floorY of [610, 790, 430]) {
        const p = placementPosition(MINIMIZED_PEER_DEFAULT, area(floorY, { width: 256, height: 200 }));
        expect(390 - (p.x + 256)).toBe(WIDGET_MARGIN);
        expect(floorY - (p.y + 200)).toBe(WIDGET_MARGIN);
      }
    });

    it('mine sits directly above it, same column (trailing edges in line), one gap apart', () => {
      const peer = { ...placementPosition(MINIMIZED_PEER_DEFAULT, area(790, { width: 256, height: 200 })), width: 256, height: 200 };
      const p = stackedWindowPosition(peer, area(790, { width: 68, height: 120 }));
      expect(p.x + 68).toBe(peer.x + 256);
      expect(peer.y - (p.y + 120)).toBe(WIDGET_MARGIN);
      expect(rectsOverlap({ ...p, width: 68, height: 120 }, peer)).toBe(false);
    });

    it('on the leading half it lines up with the leading edge; with no room above it goes below', () => {
      const l = area(790, { width: 68, height: 120 });
      const low = { x: 12, y: 578, width: 256, height: 200 };
      expect(stackedWindowPosition(low, l)).toEqual({ x: 12, y: 578 - 12 - 120 });
      // Right under the header (minY = 47 + 108 + 12 = 167): below instead, never under the header.
      const high = { x: 12, y: 167, width: 256, height: 200 };
      expect(stackedWindowPosition(high, l)).toEqual({ x: 12, y: 167 + 200 + 12 });
    });

    it('a short screen with no room above or below puts it beside, still on screen', () => {
      const l = widgetLayout({ viewportWidth: 800, floorY: 400, widgetWidth: 68, widgetHeight: 120, safeArea: { top: 0, left: 0, right: 0 } });
      const peer = { x: 800 - 12 - 256, y: 400 - 12 - 200, width: 256, height: 200 };
      const p = stackedWindowPosition(peer, l);
      expect(rectsOverlap({ ...p, width: 68, height: 120 }, peer)).toBe(false);
      expect(p.x + 68).toBe(peer.x - 12);
    });
  });

  describe('two windows on one screen (§4, §5): never in each other\'s corner, never overlapping', () => {
    const layout = layoutFor(375, 667, false); // 100 x 150 windows
    const at = (corner: PipCorner) => ({ ...pipCornerPosition(corner, layout), width: PIP_WIDTH, height: PIP_HEIGHT });

    it('full screen defaults: mine top-right, theirs bottom-left (screen corners, also in RTL)', () => {
      expect(defaultFullScreenCorner('self')).toBe('top-trailing');
      expect(defaultFullScreenCorner('peer')).toBe('bottom-leading');
      const rtl = layoutFor(375, 667, true, true);
      expect(pipCornerPosition(defaultFullScreenCorner('self', true), rtl).x).toBe(375 - PIP_MARGIN - PIP_WIDTH);
      expect(pipCornerPosition(defaultFullScreenCorner('peer', true), rtl).x).toBe(PIP_MARGIN);
    });

    it('a release near the occupied corner does not snap into it and settles clear of the other window', () => {
      const other = at('bottom-leading');
      const settled = settlePlacementAvoiding({ x: other.x + 10, y: other.y - 10 }, layout, other);
      expect(settled).not.toEqual({ kind: 'corner', corner: 'bottom-leading' });
      const p = placementPosition(settled, layout);
      expect(rectsOverlap({ ...p, width: PIP_WIDTH, height: PIP_HEIGHT }, other)).toBe(false);
    });

    it('free corners still snap; without another window it is plain settlePlacement', () => {
      const other = at('bottom-leading');
      const spot = pipCornerPosition('top-leading', layout);
      expect(settlePlacementAvoiding({ x: spot.x + 20, y: spot.y + 20 }, layout, other)).toEqual({ kind: 'corner', corner: 'top-leading' });
      expect(settlePlacementAvoiding({ x: 140, y: 300 }, layout, null)).toEqual(settlePlacement({ x: 140, y: 300 }, layout));
    });

    it('a window whose spot the other already holds is drawn in the nearest clear corner', () => {
      const other = at('bottom-leading');
      const p = placementPositionAvoiding({ kind: 'corner', corner: 'bottom-leading' }, layout, other);
      expect(p).toEqual(pipCornerPosition('bottom-trailing', layout));
      expect(placementPositionAvoiding({ kind: 'corner', corner: 'top-leading' }, layout, other)).toEqual(
        pipCornerPosition('top-leading', layout)
      );
    });
  });

  describe('the call widget: above the composer / tab bar, the bottom gap equal to the side margin', () => {
    const widget = (floorY: number) =>
      widgetLayout({ viewportWidth: 390, floorY, widgetWidth: 240, widgetHeight: 200, safeArea: { top: 47, left: 0, right: 0 } });

    it('the bottom corners sit one side margin above the floor', () => {
      for (const floorY of [600, 720, 480]) {
        const l = widget(floorY);
        const p = pipCornerPosition('bottom-trailing', l);
        expect(floorY - (p.y + 200)).toBe(WIDGET_MARGIN);
        expect(390 - (p.x + 240)).toBe(WIDGET_MARGIN);
        expect(pipCornerPosition('bottom-leading', l).x).toBe(WIDGET_MARGIN);
      }
    });

    it('a drag below the floor is held above it', () => {
      const l = widget(600);
      expect(clampPipPosition({ x: 50, y: 5000 }, l).y + 200).toBe(600 - WIDGET_MARGIN);
    });

    it('the floor is the highest composer / tab bar on screen, else the bottom of the screen', () => {
      // Chat on a phone: the composer (top 610) sits above the tab bar (top 790).
      expect(widgetFloorY({ floorTops: [610, 790], viewportBottom: 844 })).toBe(610);
      // Any other tab: the tab bar.
      expect(widgetFloorY({ floorTops: [790], viewportBottom: 844 })).toBe(790);
      // Desktop without a tab bar: the bottom of the screen less its safe area.
      expect(widgetFloorY({ floorTops: [], viewportBottom: 900, safeAreaBottom: 0 })).toBe(900);
      expect(widgetFloorY({ floorTops: [], viewportBottom: 844, safeAreaBottom: 34 })).toBe(810);
      // The keyboard is up: the visible viewport ends at 500 and the composer moved to 430.
      expect(widgetFloorY({ floorTops: [430], viewportBottom: 500 })).toBe(430);
      // Something marked but near the top of the screen is not a floor.
      expect(widgetFloorY({ floorTops: [40, 790], viewportBottom: 844 })).toBe(790);
    });
  });
});

describe('the visible call area (§1): the main picture is never under the controls bar or the top strip', () => {
  const stage = { width: 1024, height: 768 };
  const fit = (aspect: number) => (area: { width: number; height: number }) => fitRect(aspect, area.width, area.height);

  it('keeps the strip and the bar clear while shown, the safe areas while hidden', () => {
    const shown = mainAreaInsets({ stripVisible: true, stripBottom: 58, safeAreaTop: 0, controlsVisible: true, controlsHeight: 80, safeAreaBottom: 0 });
    expect(shown).toEqual({ top: 58, bottom: 80 });
    const hidden = mainAreaInsets({ stripVisible: false, stripBottom: 58, safeAreaTop: 47, controlsVisible: false, controlsHeight: 80, safeAreaBottom: 34 });
    expect(hidden).toEqual({ top: 47, bottom: 34 });
    // A phone's bar includes its bottom safe area: never less than the safe area.
    expect(mainAreaInsets({ stripVisible: true, stripBottom: 20, safeAreaTop: 47, controlsVisible: true, controlsHeight: 20, safeAreaBottom: 34 })).toEqual({
      top: 47,
      bottom: 34,
    });
  });

  it('a portrait phone screen is fitted whole into the visible area, keeping its shape', () => {
    const aspect = 1170 / 2532;
    const r = fitVisibleArea(stage, { top: 58, bottom: 80 }, fit(aspect));
    expect(r.size.height).toBe(630);
    expect(r.size.width / r.size.height).toBeCloseTo(aspect, 6);
    expect(r).toMatchObject({ top: 58, bottom: 80 });
    // The bar hidden: it grows into the freed space.
    expect(fitVisibleArea(stage, { top: 58, bottom: 0 }, fit(aspect)).size.height).toBe(710);
  });

  it('keeps clear of the "show controls" handle only when the picture would run under it', () => {
    const handle = { x: 1024 - 12 - 150, y: 768 - 12 - 40, width: 150, height: 40 };
    // Portrait: the bottom-right corner is empty, the whole height is used.
    expect(fitVisibleArea(stage, { top: 0, bottom: 0 }, fit(9 / 19.5), handle).bottom).toBe(0);
    // 16:9 letterboxed (576 tall, bottom at 672): clear of the handle already.
    expect(fitVisibleArea(stage, { top: 0, bottom: 0 }, fit(16 / 9), handle).bottom).toBe(0);
    // 4:3 fills the screen: it stops above the handle.
    const r = fitVisibleArea(stage, { top: 0, bottom: 0 }, fit(4 / 3), handle);
    expect(r.bottom).toBe(52);
    expect(r.size.height).toBe(716);
  });
});

describe('video shape: whole, in a window of its own shape', () => {
  it('fits the window to the video and letterboxes it in the space it has', () => {
    expect(fitRect(9 / 16, 1000, 800)).toEqual({ width: 450, height: 800 }); // portrait on a wide screen
    expect(fitRect(16 / 9, 390, 844)).toEqual({ width: 390, height: 390 / (16 / 9) }); // landscape on a phone
    expect(fitRect(null, 390, 844)).toEqual({ width: 390, height: 844 }); // unknown: the whole space
  });

  it('the small window follows the video: portrait, landscape, or the default 100 x 150', () => {
    expect(pipSizeForAspect(null)).toEqual({ width: PIP_WIDTH, height: PIP_HEIGHT });
    expect(pipSizeForAspect(9 / 16)).toEqual({ width: 84, height: 150 });
    expect(pipSizeForAspect(16 / 9)).toEqual({ width: 150, height: 84 });
    expect(pipSizeForAspect(4 / 3, 180)).toEqual({ width: 180, height: 135 });
  });

  it('a rotation is a shape change (zoom resets); a tiny size change is not', () => {
    expect(aspectShapeChanged(16 / 9, 9 / 16)).toBe(true);
    expect(aspectShapeChanged(1280 / 720, 1276 / 720)).toBe(false);
    expect(aspectShapeChanged(null, 9 / 16)).toBe(false);
  });

  it('a portrait share on a wide screen goes side by side with the camera; otherwise main', () => {
    expect(shareLayoutFor({ stageWidth: 1440, stageHeight: 900, shareAspect: 9 / 19.5, peerVideoLive: true })).toBe('side-by-side');
    expect(shareLayoutFor({ stageWidth: 1440, stageHeight: 900, shareAspect: 16 / 10, peerVideoLive: true })).toBe('main');
    expect(shareLayoutFor({ stageWidth: 390, stageHeight: 844, shareAspect: 9 / 19.5, peerVideoLive: true })).toBe('main');
    expect(shareLayoutFor({ stageWidth: 1440, stageHeight: 900, shareAspect: 9 / 19.5, peerVideoLive: false })).toBe('main');
  });

  it('side by side: same height, each its own shape, both fit', () => {
    const [share, camera] = sideBySideSizes({ width: 1400, height: 860 }, [9 / 19.5, 16 / 9], 16);
    expect(share.height).toBe(camera.height);
    expect(share.width / share.height).toBeCloseTo(9 / 19.5);
    expect(camera.width / camera.height).toBeCloseTo(16 / 9);
    expect(share.width + camera.width + 16).toBeLessThanOrEqual(1400 + 1e-9);
    expect(share.height).toBeLessThanOrEqual(860);
  });
});

describe('zoom and pan', () => {
  const size = { width: 400, height: 300 };

  it('stays within 1x-4x', () => {
    expect(clampZoom({ scale: 9, x: 0, y: 0 }, size).scale).toBe(ZOOM_MAX);
    expect(clampZoom({ scale: 0.2, x: 0, y: 0 }, size).scale).toBe(1);
    expect(zoomAround(ZOOM_FIT, 0.5, { x: 0, y: 0 }, size)).toEqual(ZOOM_FIT);
    expect(isZoomed(ZOOM_FIT)).toBe(false);
  });

  it('never leaves empty space inside the window', () => {
    // At 2x the picture is 800 x 600: it can move at most 200 / 150 px from centre.
    expect(clampZoom({ scale: 2, x: 999, y: -999 }, size)).toEqual({ scale: 2, x: 200, y: -150 });
    expect(panZoom({ scale: 2, x: 190, y: 0 }, 50, 0, size).x).toBe(200);
    // At fit nothing can move.
    expect(panZoom(ZOOM_FIT, 30, 30, size)).toEqual(ZOOM_FIT);
  });

  describe('zoomed in, the picture uses the whole call area (§1)', () => {
    // A portrait video (450 x 800 fitted window) on a 1000 x 800 call area.
    const fitted = { width: 450, height: 800 };
    const area = { width: 1000, height: 800 };

    it('an axis on which the zoomed picture is still smaller than the area stays centred', () => {
      // 2x: 900 x 1600. Narrower than the area: x is held at 0; taller: y may move 400 px either way.
      expect(clampZoom({ scale: 2, x: 300, y: 999 }, fitted, area)).toEqual({ scale: 2, x: 0, y: 400 });
      expect(panZoom({ scale: 2, x: 0, y: 0 }, -80, -50, fitted, area)).toEqual({ scale: 2, x: 0, y: -50 });
    });

    it('an axis on which it is larger pans to the picture edge and no further (no empty space)', () => {
      // 3x: 1350 x 2400 in 1000 x 800: at most 175 / 800 px from centre.
      expect(clampZoom({ scale: 3, x: -999, y: -999 }, fitted, area)).toEqual({ scale: 3, x: -175, y: -800 });
      const z = clampZoom({ scale: 3, x: 175, y: 800 }, fitted, area);
      // The picture's left / top edges meet the area's edges exactly.
      expect(z).toEqual({ scale: 3, x: 175, y: 800 });
      expect(z.x - (3 * fitted.width) / 2).toBe(-area.width / 2);
      expect(z.y - (3 * fitted.height) / 2).toBe(-area.height / 2);
    });

    it('fills beyond the fitted window: the pan range is larger than clamping to the window allowed', () => {
      const inWindow = clampZoom({ scale: 2, x: 0, y: 999 }, fitted);
      const inArea = clampZoom({ scale: 2, x: 0, y: 999 }, fitted, area);
      expect(inWindow.y).toBe(400);
      expect(inArea.y).toBe(400);
      // Width: the window clamp would allow 225 px of sideways pan, the whole area none (centred).
      expect(clampZoom({ scale: 2, x: 999, y: 0 }, fitted).x).toBe(225);
      expect(clampZoom({ scale: 2, x: 999, y: 0 }, fitted, area).x).toBe(0);
    });

    it('zooming around a point keeps it still as far as the clamp allows', () => {
      const focal = { x: 0, y: 200 };
      const z = zoomAround(ZOOM_FIT, 2, focal, fitted, area);
      expect(z.scale).toBe(2);
      expect((focal.y - z.y) / z.scale).toBeCloseTo(focal.y);
      expect(z.x).toBe(0);
    });
  });

  it('keeps the point under the fingers / pointer still while zooming', () => {
    const focal = { x: 100, y: -50 };
    const z = zoomAround(ZOOM_FIT, 2, focal, size);
    // Content under the focal point before: (focal - t) / s = focal. After: same point.
    expect((focal.x - z.x) / z.scale).toBeCloseTo(focal.x);
    expect((focal.y - z.y) / z.scale).toBeCloseTo(focal.y);
  });

  it('reports zoomed | reset (call.video_zoom values)', () => {
    expect(UI_ELEMENTS[UiElement.CALL_VIDEO_ZOOM].values).toEqual(['zoomed', 'reset']);
  });
});

describe('controls auto-hide rules', () => {
  const allowed: ControlsAutoHideContext = {
    isVideo: true,
    state: 'connected',
    peerVideoShowing: true,
    screenShareState: 'none',
    screenRequestOpen: false,
    focusWithinControls: false,
    screenReaderActive: false,
  };

  it('may auto-hide on a connected video call with the peer video showing', () => {
    expect(controlsMayAutoHide(allowed)).toBe(true);
    expect(CONTROLS_AUTO_HIDE_MS).toBe(4000);
  });

  it.each<[string, Partial<ControlsAutoHideContext>]>([
    ['voice call', { isVideo: false }],
    ['idle', { state: 'idle' }],
    ['ringing', { state: 'ringing' }],
    ['connecting', { state: 'connecting' }],
    ['ended', { state: 'ended' }],
    ['peer video not showing', { peerVideoShowing: false }],
    ['screen share requested', { screenShareState: 'requesting' }],
    ['sending a screen share', { screenShareState: 'sending' }],
    ['viewing a screen share', { screenShareState: 'receiving' }],
    ['incoming share request dialog', { screenRequestOpen: true }],
    ['focus / caption menu inside the controls', { focusWithinControls: true }],
    ['screen reader running', { screenReaderActive: true }],
  ])('never auto-hides: %s', (_label, patch) => {
    expect(controlsMayAutoHide({ ...allowed, ...patch })).toBe(false);
  });
});

/** Manual timer: `advance(ms)` fires due callbacks. */
function fakeTimer() {
  let now = 0;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timer: ControlsTimer = {
    set: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (id) => {
      pending.delete(id as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, entry] of [...pending.entries()].sort((a, b) => a[1].at - b[1].at)) {
      if (entry.at <= now) {
        pending.delete(id);
        entry.fn();
      }
    }
  };
  return { timer, advance, pendingCount: () => pending.size };
}

describe('ControlsVisibilityController', () => {
  function setup() {
    const t = fakeTimer();
    const changes: boolean[] = [];
    const c = new ControlsVisibilityController({ timer: t.timer, onChange: (v) => changes.push(v) });
    return { ...t, c, changes };
  }

  it('starts shown and never hides while auto-hide is not allowed', () => {
    const { c, advance, pendingCount } = setup();
    c.setAllowed(false);
    advance(60_000);
    expect(c.isVisible()).toBe(true);
    expect(pendingCount()).toBe(0);
  });

  it('hides 4 s after auto-hide becomes allowed', () => {
    const { c, advance, changes } = setup();
    c.setAllowed(true);
    advance(3999);
    expect(c.isVisible()).toBe(true);
    advance(1);
    expect(c.isVisible()).toBe(false);
    expect(changes).toEqual([false]);
  });

  it('any interaction resets the 4 s timer', () => {
    const { c, advance } = setup();
    c.setAllowed(true);
    advance(3000);
    c.activity();
    advance(3000);
    expect(c.isVisible()).toBe(true);
    advance(1000);
    expect(c.isVisible()).toBe(false);
  });

  it('a tap toggles (returning the telemetry value) and showing re-arms the timer', () => {
    const { c, advance } = setup();
    c.setAllowed(true);
    expect(c.toggle()).toBe('hidden');
    expect(c.isVisible()).toBe(false);
    expect(c.toggle()).toBe('shown');
    expect(c.isVisible()).toBe(true);
    advance(CONTROLS_AUTO_HIDE_MS);
    expect(c.isVisible()).toBe(false);
    expect(UI_ELEMENTS[UiElement.CALL_CONTROLS_TOGGLE].values).toEqual(['shown', 'hidden']);
  });

  it('a tap does nothing (and tracks nothing) while the controls are pinned', () => {
    const { c } = setup();
    c.setAllowed(false);
    expect(c.toggle()).toBeNull();
    expect(c.isVisible()).toBe(true);
  });

  it('shows the controls again, and keeps them, when auto-hide stops being allowed', () => {
    const { c, advance } = setup();
    c.setAllowed(true);
    advance(CONTROLS_AUTO_HIDE_MS);
    expect(c.isVisible()).toBe(false);
    c.setAllowed(false); // e.g. the peer video dropped, or a share request arrived
    expect(c.isVisible()).toBe(true);
    advance(60_000);
    expect(c.isVisible()).toBe(true);
  });

  it('activity while hidden does not show them; a key press does', () => {
    const { c, advance } = setup();
    c.setAllowed(true);
    advance(CONTROLS_AUTO_HIDE_MS);
    c.activity();
    expect(c.isVisible()).toBe(false);
    c.reveal();
    expect(c.isVisible()).toBe(true);
    advance(CONTROLS_AUTO_HIDE_MS);
    expect(c.isVisible()).toBe(false);
  });

  it('dispose cancels the pending hide', () => {
    const { c, advance, pendingCount } = setup();
    c.setAllowed(true);
    c.dispose();
    expect(pendingCount()).toBe(0);
    advance(CONTROLS_AUTO_HIDE_MS);
    expect(c.isVisible()).toBe(true);
  });
});
