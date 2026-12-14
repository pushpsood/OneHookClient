import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Captions,
  CaptionsOff,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Languages,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  MonitorX,
  PhoneOff,
  SwitchCamera,
  UserRound,
  UserRoundX,
  Video,
  VideoOff,
} from 'lucide-react';
import type { CallMedia } from '../../api/calls';
import type { CallSessionState, DeviceKind, ScreenShareState } from '../../lib/call-session';
import type { CaptionUiState } from '../../lib/call-captions';
import type { CameraOption, ScreenShareNotice } from '../../lib/call-controller';
import { peerDeviceLabel } from '../../lib/call-device';
import { UiElement, trackProps, trackUi, type UiElementId } from '../../lib/analytics/analytics';
import {
  ControlsVisibilityController,
  DEFAULT_PEER_VIDEO,
  DEFAULT_SELF_VIEW,
  PIP_MARGIN,
  WIDE_STAGE_MIN_WIDTH,
  aspectShapeChanged,
  assignFeeds,
  clampPipPosition,
  clampWindowScale,
  controlsMayAutoHide,
  controlsMayToggle,
  defaultFullScreenCorner,
  fitRect,
  fitVisibleArea,
  isTapGesture,
  isZoomed,
  mainAreaInsets,
  nearestScreenCorner,
  pipBottomInset,
  pipCornerPosition,
  pipSizeForAspect,
  pipTopInset,
  placementPosition,
  placementPositionAvoiding,
  resizeAnchor,
  resizeAround,
  scaledWindowSize,
  settlePlacementAvoiding,
  settleResizedWindow,
  shareLayoutFor,
  shouldMirrorLocal,
  sideBySideSizes,
  swapBigFeed,
  videoAspect,
  windowRoom,
  type BigFeed,
  type ControlsTimer,
  type FeedAssignment,
  type FeedView,
  type PipCorner,
  type PipLayout,
  type PipPlacement,
  type Point,
  type Rect,
  type ResizedWindow,
  type ScreenSide,
  type SelfViewPrefs,
  type Size,
  type ZoomState,
} from '../../lib/call-video-layout';
import {
  CallDurationText,
  MinimizedCallPanel,
  placementLabel,
  useWidgetPlacement,
  type WidgetBox,
  type WidgetResizing,
} from './MinimizedCallWidget';
import { useVideoZoom } from './useVideoZoom';
import { useWindowResize, type ResizeStart } from './useWindowResize';

/**
 * Target languages offered in the in-call caption menu (§12.5 / D12). The viewer's target defaults to
 * the device locale; this list lets them change it in-call. The on-device translation engine decides
 * whether a pair is actually available — an unsupported pick just shows the original with a note, it
 * never reaches a cloud translator. Codes are BCP-47 base subtags.
 */
const CAPTION_LANGUAGES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'हिन्दी (Hindi)' },
  { code: 'bn', label: 'বাংলা (Bengali)' },
  { code: 'ta', label: 'தமிழ் (Tamil)' },
  { code: 'te', label: 'తెలుగు (Telugu)' },
  { code: 'mr', label: 'मराठी (Marathi)' },
  { code: 'gu', label: 'ગુજરાતી (Gujarati)' },
  { code: 'kn', label: 'ಕನ್ನಡ (Kannada)' },
  { code: 'ur', label: 'اردو (Urdu)' },
  { code: 'es', label: 'Español (Spanish)' },
  { code: 'fr', label: 'Français (French)' },
  { code: 'de', label: 'Deutsch (German)' },
  { code: 'pt', label: 'Português (Portuguese)' },
  { code: 'ar', label: 'العربية (Arabic)' },
  { code: 'zh', label: '中文 (Chinese)' },
  { code: 'ja', label: '日本語 (Japanese)' },
];

/** The base (ISO 639) subtag, lowercased, so an `en-US` target still matches the `en` menu option. */
function baseSubtag(code: string): string {
  return (code ?? '').toLowerCase().split('-')[0];
}

/**
 * Attaches a MediaStream to a <video>. Calls play() explicitly: Safari (and iOS WebKit) often leave an
 * autoplay element paused when srcObject is set after mount or a track is added later. A swap only
 * changes which stream an element shows; the tracks themselves are never touched.
 */
function VideoTile({
  stream,
  muted,
  className,
  label,
  onAspect,
}: {
  stream: MediaStream | null;
  muted?: boolean;
  className?: string;
  label: string;
  /** The video's shape (width / height) once its first frame is known, and whenever it changes. */
  onAspect?: (aspect: number | null) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const onAspectRef = useRef(onAspect);
  onAspectRef.current = onAspect;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) void el.play?.()?.catch(() => undefined);
  }, [stream]);
  // A rotated sender changes the intrinsic size mid-stream: `resize` reports it.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const report = () => onAspectRef.current?.(videoAspect(el.videoWidth, el.videoHeight));
    report();
    el.addEventListener('loadedmetadata', report);
    el.addEventListener('resize', report);
    return () => {
      el.removeEventListener('loadedmetadata', report);
      el.removeEventListener('resize', report);
    };
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      aria-label={label}
      className={className}
    />
  );
}

/**
 * Plays the remote audio for EVERY call, audio-only or video. The remote <video> tile is muted so
 * sound never depends on whether the video tile is mounted (it falls back to the avatar until frames
 * arrive) and is never played twice.
 */
function RemoteAudio({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (stream) void el.play?.()?.catch(() => undefined);
  }, [stream]);
  return <audio ref={ref} autoPlay aria-hidden="true" className="hidden" />;
}

/**
 * True while the stream carries a remote video track that is actually receiving frames. A remote
 * track exists (muted) as soon as the answer is applied, long before media flows; showing it then is
 * what made the call look like "only my own video is visible" over a black screen.
 */
function useHasLiveVideo(stream: MediaStream | null): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!stream) {
      setLive(false);
      return;
    }
    const tracks = stream.getVideoTracks();
    const update = () =>
      setLive(tracks.some((t) => t.readyState === 'live' && !t.muted && t.enabled !== false));
    update();
    for (const t of tracks) {
      t.addEventListener?.('mute', update);
      t.addEventListener?.('unmute', update);
      t.addEventListener?.('ended', update);
    }
    return () => {
      for (const t of tracks) {
        t.removeEventListener?.('mute', update);
        t.removeEventListener?.('unmute', update);
        t.removeEventListener?.('ended', update);
      }
    };
  }, [stream]);
  return live;
}

/** Callback ref + the element's layout size (offset box, so fade/slide transforms do not affect it). */
function useMeasuredSize<T extends HTMLElement>(): [(el: T | null) => void, Size] {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) {
      setSize({ width: 0, height: 0 });
      return;
    }
    const read = () =>
      setSize((prev) =>
        prev.width === el.offsetWidth && prev.height === el.offsetHeight
          ? prev
          : { width: el.offsetWidth, height: el.offsetHeight }
      );
    read();
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(read);
      observer.current.observe(el);
    }
  }, []);
  return [ref, size];
}

/** Callback ref + the element's layout box within its offset parent (the call surface). */
function useMeasuredBox<T extends HTMLElement>(): [(el: T | null) => void, Rect] {
  const [box, setBox] = useState<Rect>({ x: 0, y: 0, width: 0, height: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) {
      setBox({ x: 0, y: 0, width: 0, height: 0 });
      return;
    }
    const read = () =>
      setBox((prev) =>
        prev.x === el.offsetLeft && prev.y === el.offsetTop && prev.width === el.offsetWidth && prev.height === el.offsetHeight
          ? prev
          : { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }
      );
    read();
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(read);
      observer.current.observe(el);
    }
  }, []);
  return [ref, box];
}

interface SafeArea {
  top: number;
  bottom: number;
  left: number;
  right: number;
  rtl: boolean;
}

/** Reads env(safe-area-inset-*) (and the text direction) from an invisible probe element. */
function useSafeArea(): [(el: HTMLDivElement | null) => void, SafeArea] {
  const [area, setArea] = useState<SafeArea>({ top: 0, bottom: 0, left: 0, right: 0, rtl: false });
  const detach = useRef<(() => void) | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    detach.current?.();
    detach.current = null;
    if (!el || typeof window === 'undefined') return;
    const read = () => {
      const style = window.getComputedStyle(el);
      const next: SafeArea = {
        top: parseFloat(style.paddingTop) || 0,
        bottom: parseFloat(style.paddingBottom) || 0,
        left: parseFloat(style.paddingLeft) || 0,
        right: parseFloat(style.paddingRight) || 0,
        rtl: style.direction === 'rtl',
      };
      setArea((prev) =>
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.left === next.left &&
        prev.right === next.right &&
        prev.rtl === next.rtl
          ? prev
          : next
      );
    };
    read();
    window.addEventListener('resize', read);
    window.addEventListener('orientationchange', read);
    detach.current = () => {
      window.removeEventListener('resize', read);
      window.removeEventListener('orientationchange', read);
    };
  }, []);
  return [ref, area];
}

/**
 * Show / hide state of the controls, driven by {@link ControlsVisibilityController}: `allowed` lets
 * them auto-hide, `toggleAllowed` lets a tap on the call surface hide / show them.
 */
function useControlsVisibility(allowed: boolean, toggleAllowed: boolean, timer?: ControlsTimer) {
  const [visible, setVisible] = useState(true);
  const [controller] = useState(() => new ControlsVisibilityController({ onChange: setVisible, timer }));
  useEffect(() => {
    controller.setAllowed(allowed, toggleAllowed);
  }, [controller, allowed, toggleAllowed]);
  useEffect(() => () => controller.dispose(), [controller]);
  return { visible, controller };
}

/**
 * Focus inside the controls pins them visible when it is keyboard focus (`:focus-visible`) or the
 * caption-language menu. A mouse click leaves focus on the button it pressed; that must not stop the
 * controls from auto-hiding.
 */
function focusPinsControls(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.tagName === 'SELECT') return true;
  try {
    return target.matches(':focus-visible');
  } catch {
    return true;
  }
}

function stateLabel(state: CallSessionState, media: CallMedia, reconnecting = false): string {
  if (reconnecting && state === 'connected') return 'Reconnecting…';
  switch (state) {
    case 'ringing':
      return 'Ringing…';
    case 'connecting':
      return 'Connecting…';
    case 'connected':
      return media === 'VIDEO' ? 'Video call connected' : 'Call connected';
    case 'ended':
      return 'Call ended';
    default:
      return 'Starting…';
  }
}

/** Fade + slight slide for the controls / top strip. Reduced motion: no animation. */
const FADE_TRANSITION =
  'motion-safe:transition motion-safe:duration-300 motion-safe:ease-out motion-reduce:transition-none';
/** A small window settling into place after a drag (slight overshoot). Reduced motion: none. */
const SNAP_TRANSITION =
  'motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:transition-none';

/** Long side of the small window: larger on a desktop-sized call screen. */
const PIP_LONG_SIDE_PHONE = 150;
const PIP_LONG_SIDE_WIDE = 180;
/** Space around (and between) the two windows of a side-by-side screen share. */
const SIDE_BY_SIDE_PADDING = 16;
const SIDE_BY_SIDE_GAP = 16;
/** The minimized window's video area fits in this box; the window is never narrower than its controls. */
const WIDGET_VIDEO_MAX_HEIGHT = 220;
const WIDGET_MIN_WIDTH = 256;
/** Long side of my own camera's separate box while minimized (§5). */
const MINIMIZED_SELF_LONG_SIDE = 120;
/**
 * Drag a small window anywhere on the full call screen; released near a corner it snaps there, and it
 * always stays inside the call area (safe area, top strip and controls kept clear). With a second
 * small window on screen (`avoid`, its resting box) it never settles over it or in its corner (§4);
 * `yieldToOther` also moves this window out of the way when the other one already sits where it
 * would be drawn. A press that barely moves is a tap (left to the window's click handler).
 * `onSettled` runs once per finished drag with where the window settled. Until the first drag the
 * window sits at `defaultCorner`.
 */
function useSmallWindowDrag(
  layout: PipLayout,
  defaultCorner: PipCorner,
  options: {
    avoid?: () => Rect | null;
    yieldToOther?: boolean;
    onSettled?: (settled: PipPlacement, layout: PipLayout) => void;
  } = {}
) {
  const [moved, setPlacement] = useState<PipPlacement | null>(null);
  const placement: PipPlacement = moved ?? { kind: 'corner', corner: defaultCorner };
  const [dragPos, setDragPos] = useState<Point | null>(null);
  const drag = useRef<{ id: number; startX: number; startY: number; origin: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const resting = options.yieldToOther
    ? placementPositionAvoiding(placement, layout, options.avoid?.() ?? null)
    : placementPosition(placement, layout);
  const position = dragPos ?? resting;

  const dropPosition = (d: NonNullable<typeof drag.current>, e: PointerEvent<HTMLElement>): Point =>
    clampPipPosition({ x: d.origin.x + e.clientX - d.startX, y: d.origin.y + e.clientY - d.startY }, layout);

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation(); // the stage's zoom / pan must not see a press on a small window
    if (drag.current) return; // a second finger: a pinch (resize), never a second drag
    suppressClick.current = false;
    drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origin: position, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && isTapGesture(e.clientX - d.startX, e.clientY - d.startY)) return;
    d.moved = true;
    setDragPos(dropPosition(d, e));
  };
  const onPointerUp = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) return; // a tap: the click handler decides
    suppressClick.current = true;
    const settled = settlePlacementAvoiding(dropPosition(d, e), layout, options.avoid?.() ?? null);
    setPlacement(settled);
    setDragPos(null);
    options.onSettled?.(settled, layout);
  };
  const onPointerCancel = () => {
    drag.current = null;
    setDragPos(null);
  };
  /** Stop a drag in progress where it started (a pinch took over); its trailing click is not a tap. */
  const cancel = () => {
    if (drag.current?.moved) suppressClick.current = true;
    drag.current = null;
    setDragPos(null);
  };
  /** True (and consumed) when this click only ended a drag. Keyboard activation (detail 0) never is. */
  const consumeDragClick = (e: MouseEvent<HTMLElement>) => {
    const swallow = suppressClick.current && e.detail !== 0;
    suppressClick.current = false;
    return swallow;
  };
  return {
    placement,
    position,
    /** Where the window sits when not being dragged. */
    resting,
    dragging: dragPos !== null,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
    consumeDragClick,
    cancel,
    /** Put the window somewhere (a resize settled it). */
    setPlacement,
  };
}

/** Clicks on these never toggle the controls: buttons and form controls, small windows, dialogs. */
const NO_TOGGLE_SELECTOR = 'button, a, input, select, textarea, label, [data-call-no-toggle]';

/**
 * The small corner handle that resizes a floating window (round 4, §2). It sits on the corner
 * opposite the window's anchor (the corner that stays put), so dragging it away from the window
 * grows it. Pointer only: on touch the window is pinched, on desktop ctrl+scroll also works.
 */
function ResizeHandle({
  anchor,
  handlers,
}: {
  anchor: ScreenSide;
  handlers: ReturnType<typeof useWindowResize>['handleHandlers'];
}) {
  const vertical = anchor.bottom ? 'top-0' : 'bottom-0';
  const horizontal = anchor.right ? 'left-0' : 'right-0';
  const cursor = anchor.right === anchor.bottom ? 'cursor-nwse-resize' : 'cursor-nesw-resize';
  const mark = `${anchor.bottom ? 'top-1.5 border-t-2' : 'bottom-1.5 border-b-2'} ${
    anchor.right ? 'left-1.5 border-l-2' : 'right-1.5 border-r-2'
  }`;
  return (
    <span
      aria-hidden="true"
      data-resize-handle=""
      data-call-no-toggle=""
      data-testid="call-resize-handle"
      data-handle-corner={`${anchor.bottom ? 'top' : 'bottom'}-${anchor.right ? 'left' : 'right'}`}
      className={`pointer-events-auto absolute z-30 ${vertical} ${horizontal} h-7 w-7 touch-none select-none ${cursor}`}
      {...handlers}
      data-track-exempt="gesture: dragging the corner handle resizes the floating window (a pointer stream); call.window_resize is reported once via trackUi when the gesture ends."
    >
      <span className={`pointer-events-none absolute h-2.5 w-2.5 border-white/90 drop-shadow ${mark}`} />
    </span>
  );
}

/** The sharer's banner: waiting for an answer, the answer, or what is being shared. */
function shareBannerText(input: {
  peerName: string;
  peerDevice: DeviceKind | null;
  screenShareState: ScreenShareState;
  notice: ScreenShareNotice | null;
}): string | null {
  const { peerName, screenShareState, notice } = input;
  if (screenShareState === 'picking') return 'Choose what to share…';
  if (screenShareState === 'requesting') return `Waiting for ${peerName} to accept on ${peerDeviceLabel(input.peerDevice)}…`;
  if (screenShareState === 'sending') return `Sharing your screen with ${peerName}`;
  if (screenShareState === 'none' && notice === 'declined') return `${peerName} declined. You can ask again.`;
  if (screenShareState === 'none' && notice === 'timeout') return `${peerName} didn't answer. You can ask again.`;
  return null;
}

/**
 * The full-screen in-call surface. Web has no earpiece/speaker toggle (browsers route audio to the
 * default output), so there is deliberately no speaker control. The call duration shows once
 * connected (on the full screen and in the widget). The screen-share button appears only when the
 * device can capture a screen: it opens the browser's screen picker in the click itself, then asks
 * the peer, with a banner while waiting (Cancel) and after the answer. An incoming share request is
 * accepted or declined inline (§11.5).
 *
 * VIDEO calls: every video is shown whole (aspect-fit) in a window of its own shape, letterboxed in
 * the space that is actually visible: above the controls bar and below the top strip while they are
 * shown, growing into the freed space when they hide (§1). A "Hide controls" button in the bar hides
 * the whole bar for the call (call.controls_bar off); a small "Show controls" handle, always on
 * screen, brings it back (on). The viewer can zoom (pinch, trackpad pinch / ctrl+wheel, +/-; 1x-4x), pan and
 * double-tap back to fit. Zoomed in, the picture uses the whole call area instead of its fitted
 * window (panning clamped to the picture's edges); the controls and small windows stay above it. My
 * own camera shows in a small window of its own shape (it can be hidden); tapping the window swaps
 * the two feeds. The other person's video can be hidden too (one setting with the minimized mode):
 * their name and initial show instead. Once the peer's video is showing, the controls and the top
 * strip hide after a few seconds without interaction and a tap on the video toggles them. A received
 * screen share gets the main area and BOTH cameras stay on screen: the sharer's camera and mine, each
 * in its own small window (or, on a wide screen, a portrait share sits side by side with their
 * camera). My camera's small window starts at the top-right, the other person's (during a share, or
 * after a swap) at the bottom-left (§4). Every small window can be dragged anywhere and snaps to a
 * corner when dropped near one, never into the corner of the other small window.
 *
 * MINIMIZE: once the call is ringing, connecting or connected, a Minimize control collapses the
 * surface into two SEPARATE boxes so the rest of the app stays usable during the call (§5): the other
 * person's box at the bottom-trailing corner above the chat composer / tab bar (name, duration, a
 * live view of their video or shared screen in its own shape, or their initial when their video is
 * hidden; Mute / my video / their video / Expand / End), and, when shown, my own camera's box
 * directly above it. Both drag anywhere and snap to corners, never overlapping each other; a tap on
 * either expands. The other person's box is the SAME component instance with the SAME root: the main <video> and the remote <audio>
 * stay mounted and only the layout changes, so minimizing never re-binds media, renegotiates or
 * interrupts audio. While minimized the root is a plain labelled region (no aria-modal, nothing
 * full-screen), so the conversation underneath takes pointer, keyboard and screen-reader input.
 */
export function InCallScreen({
  peerName,
  media,
  state,
  localStream,
  remoteStream,
  screenStream,
  muted,
  cameraOff,
  canSendScreen,
  screenShareState,
  screenRequest,
  screenShareNotice = null,
  peerDevice = null,
  captions,
  captionsSupported,
  selfView = DEFAULT_SELF_VIEW,
  peerVideo = DEFAULT_PEER_VIDEO,
  cameras = [],
  cameraId = null,
  onToggleMute,
  onToggleCamera,
  onStartScreenShare,
  onStopScreenShare,
  onCancelScreenShare,
  onAcceptScreenShare,
  onDeclineScreenShare,
  onEnableCaptions,
  onDisableCaptions,
  onSelectCaptionLanguage,
  onSetSelfView,
  onSetPeerVideo,
  onSelectCamera,
  onHangup,
  minimized = false,
  onMinimize,
  onExpand,
  connectedAt = null,
  reconnecting = false,
  controlsTimer,
}: {
  peerName: string;
  media: CallMedia;
  state: CallSessionState;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  screenStream: MediaStream | null;
  muted: boolean;
  cameraOff: boolean;
  canSendScreen: boolean;
  screenShareState: ScreenShareState;
  screenRequest: string | null;
  /** SHARER: the last request was declined / went unanswered. */
  screenShareNotice?: ScreenShareNotice | null;
  /** The peer's device (names it in "Waiting for … on their phone"), if they said. */
  peerDevice?: DeviceKind | null;
  /** On-device caption / translation state (§12), or null before the control channel is open. */
  captions: CaptionUiState | null;
  /** Whether this browser can do on-device captions at all (drives the disabled toggle). */
  captionsSupported: boolean;
  /** My own video on the full screen / in the widget, for this call (§6). */
  selfView?: SelfViewPrefs;
  /** The other person's camera video is shown, full screen and minimized alike (§5). Default true. */
  peerVideo?: boolean;
  /** This device's cameras; the camera menu shows when there is more than one (§8). */
  cameras?: CameraOption[];
  cameraId?: string | null;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  /** Must open the screen picker synchronously (it runs inside the click). */
  onStartScreenShare: () => void;
  onStopScreenShare: () => void;
  onCancelScreenShare?: () => void;
  onAcceptScreenShare: () => void;
  onDeclineScreenShare: () => void;
  onEnableCaptions: () => void;
  onDisableCaptions: () => void;
  onSelectCaptionLanguage: (lang: string) => void;
  onSetSelfView?: (surface: keyof SelfViewPrefs, visible: boolean) => void;
  onSetPeerVideo?: (visible: boolean) => void;
  onSelectCamera?: (deviceId: string) => void;
  onHangup: () => void;
  /** Collapsed into the floating call widget (the call and its media keep running). */
  minimized?: boolean;
  /** Collapse into the widget. The Minimize control is offered only when this is provided. */
  onMinimize?: () => void;
  /** Restore the full-screen call from the widget. */
  onExpand?: () => void;
  /** Epoch ms the call connected, for the duration clock. */
  connectedAt?: number | null;
  /** The connected call dropped and is recovering: shows "Reconnecting…" (full screen and widget). */
  reconnecting?: boolean;
  /** Auto-hide timer; injectable for tests (defaults to setTimeout). */
  controlsTimer?: ControlsTimer;
}) {
  const isVideo = media === 'VIDEO';
  const remoteVideoLive = useHasLiveVideo(remoteStream);
  const sharing = screenShareState === 'sending';
  const viewingShare = screenShareState === 'receiving' && screenStream;
  const captionsOn = Boolean(captions?.localEnabled);
  const peerCaptioning = Boolean(captions?.peerCaptioning);
  // Captions are offered while connected (the control channel is up). The toggle is disabled with a
  // reason when on-device recognition is not usable here (§12.2) — it NEVER falls back to the cloud.
  const showCaptionControls = captionsSupported && state === 'connected';
  const captionDisabledReason = !captions
    ? 'Preparing captions…'
    : captions.localAvailable
      ? undefined
      : (captions.localNeedsInstall
          ? captions.localUnavailableReason ?? 'Download the language pack'
          : captions.localUnavailableReason ?? 'Not supported on this device');
  const connectedSince = state === 'connected' ? connectedAt : null;

  // ── Measurements ─────────────────────────────────────────────────────────────────────────────────
  const [rootSizeRef, rootSize] = useMeasuredSize<HTMLDivElement>();
  const [stageSizeRef, stage] = useMeasuredSize<HTMLDivElement>();
  const [controlsSizeRef, controlsSize] = useMeasuredSize<HTMLDivElement>();
  const [stripSizeRef, stripSize] = useMeasuredSize<HTMLDivElement>();
  const [captionsSizeRef, captionsSize] = useMeasuredSize<HTMLDivElement>();
  const [minimizeBoxRef, minimizeBox] = useMeasuredBox<HTMLButtonElement>();
  const [showBarBoxRef, showBarBox] = useMeasuredBox<HTMLButtonElement>();
  const [safeAreaRef, safe] = useSafeArea();
  const rootEl = useRef<HTMLDivElement | null>(null);
  const stageEl = useRef<HTMLDivElement | null>(null);
  const controlsEl = useRef<HTMLDivElement | null>(null);
  const primaryResizeRef = useRef<((el: HTMLElement | null) => void) | null>(null);
  const setRootRef = useCallback(
    (el: HTMLDivElement | null) => {
      rootEl.current = el;
      rootSizeRef(el);
      primaryResizeRef.current?.(el);
    },
    [rootSizeRef]
  );
  const setStageRef = useCallback(
    (el: HTMLDivElement | null) => {
      stageEl.current = el;
      stageSizeRef(el);
    },
    [stageSizeRef]
  );
  const setControlsRef = useCallback(
    (el: HTMLDivElement | null) => {
      controlsEl.current = el;
      controlsSizeRef(el);
    },
    [controlsSizeRef]
  );

  // ── Video shapes (width / height of each video, once its first frame is known) ────────────────
  const [mainAspect, setMainAspect] = useState<number | null>(null);
  const [mainShapeEpoch, setMainShapeEpoch] = useState(0);
  const mainAspectRef = useRef<number | null>(null);
  const onMainAspect = useCallback((aspect: number | null) => {
    if (aspect === null) return; // between streams: keep the last shape until the next frame
    if (aspectShapeChanged(mainAspectRef.current, aspect)) setMainShapeEpoch((n) => n + 1);
    mainAspectRef.current = aspect;
    setMainAspect((prev) => (prev === aspect ? prev : aspect));
  }, []);
  const [sideAspect, setSideAspect] = useState<number | null>(null);
  const onSideAspect = useCallback((aspect: number | null) => {
    if (aspect !== null) setSideAspect(aspect);
  }, []);
  const [pipAspect, setPipAspect] = useState<number | null>(null);
  const onPipAspect = useCallback((aspect: number | null) => {
    if (aspect !== null) setPipAspect(aspect);
  }, []);
  const [peerPipAspect, setPeerPipAspect] = useState<number | null>(null);
  const onPeerPipAspect = useCallback((aspect: number | null) => {
    if (aspect !== null) setPeerPipAspect(aspect);
  }, []);
  const [selfAspect, setSelfAspect] = useState<number | null>(null);
  const onSelfAspect = useCallback((aspect: number | null) => {
    if (aspect !== null) setSelfAspect(aspect);
  }, []);

  // ── Floating window sizes (round 4, §2): each window's scale over its default (smallest) size,
  // remembered for the call (this component lives as long as the call). Keys: `full:self` /
  // `full:peer` (the full-screen small windows, per person), `min:peer` (the minimized primary box),
  // `min:self` and `min:peerCam` (the minimized camera boxes).
  const [windowScales, setWindowScales] = useState<Record<string, number>>({});
  const scaleOf = (key: string) => windowScales[key] ?? 1;
  const setScale = (key: string, scale: number) =>
    setWindowScales((prev) => (prev[key] === scale ? prev : { ...prev, [key]: scale }));
  /** The minimized boxes' placement area as last laid out (sizes are clamped to its room). */
  const [widgetArea, setWidgetArea] = useState<Omit<PipLayout, 'pipWidth' | 'pipHeight'> | null>(null);
  const widgetRoom = widgetArea ? windowRoom(widgetArea) : null;
  const clampToWidget = (scale: number, base: Size, chrome?: Size) =>
    widgetRoom ? clampWindowScale(scale, base, widgetRoom, chrome) : clampWindowScale(scale, base, { width: Infinity, height: Infinity });

  // ── Which feed is big, which is small (swap moves renderers only, never media) ──────────────────
  const [bigFeed, setBigFeed] = useState<BigFeed>('peer');
  const localVideoTrack = localStream?.getVideoTracks?.()[0];
  const localVideoOn = Boolean(localVideoTrack) && !cameraOff;
  // Camera off (or the stream came up without video): show the camera-off icon. Before the camera
  // has started at all the self view is an empty tile.
  const selfCameraOff = cameraOff || Boolean(localStream && !localVideoTrack);
  const localMirrored = shouldMirrorLocal(localVideoTrack?.getSettings?.().facingMode);
  const canSwap = isVideo && !viewingShare && selfView.full;
  // The other person's camera is on screen: receiving frames and not hidden by the viewer (§5).
  const peerVideoShown = isVideo && remoteVideoLive && peerVideo;
  const shareLayout =
    !minimized && viewingShare
      ? shareLayoutFor({
          stageWidth: stage.width,
          stageHeight: stage.height,
          shareAspect: mainAspect,
          peerVideoLive: peerVideoShown,
        })
      : 'main';
  const unzoomedFeeds = assignFeeds<MediaStream>({
    // The widget always shows the peer (or their shared screen). Only the stream bound to the
    // existing <video> elements changes; neither element is remounted.
    bigFeed: canSwap && !minimized ? bigFeed : 'peer',
    localStream,
    remoteStream,
    screenStream: viewingShare ? screenStream : null,
    localVideoOn,
    remoteVideoLive: isVideo && remoteVideoLive,
    localMirrored,
    selfViewVisible: selfView.full,
    peerVideoVisible: peerVideo,
    shareLayout,
  });
  const mainShowsMedia = unzoomedFeeds.main.kind === 'share' || unzoomedFeeds.main.kind === 'video';
  const canMinimize = Boolean(onMinimize) && (state === 'ringing' || state === 'connecting' || state === 'connected');
  const showNameInStrip = isVideo
    ? !(unzoomedFeeds.main.kind === 'placeholder' && unzoomedFeeds.main.who === 'peer')
    : unzoomedFeeds.main.kind === 'share';

  // ── Controls visibility ───────────────────────────────────────────────────────────────────────
  const [focusPinned, setFocusPinned] = useState(false);
  const autoHideAllowed = controlsMayAutoHide({
    isVideo,
    state,
    peerVideoShowing: peerVideoShown,
    screenShareState,
    screenRequestOpen: Boolean(screenRequest),
    focusWithinControls: focusPinned,
    // Browsers do not expose whether a screen reader is running; keyboard / screen-reader focus in
    // the controls pins them instead (focusPinned), and hidden controls stay in the a11y tree.
    screenReaderActive: false,
  });
  // A tap on the surface hides / shows them on every connected video call (round 4, §4): sharing,
  // viewing a share (zoomed or side by side), after a swap, with captions on.
  const tapToggleAllowed = controlsMayToggle({
    isVideo,
    state,
    screenRequestOpen: Boolean(screenRequest),
    screenReaderActive: false,
  });
  const { visible: controlsVisible, controller } = useControlsVisibility(autoHideAllowed, tapToggleAllowed, controlsTimer);
  const controlsHidden = isVideo && !controlsVisible;
  // The viewer hid the controls bar (§1, video calls): a small handle brings it back. Per call (this
  // component lives as long as the call), shown by default.
  const [barHidden, setBarHidden] = useState(false);
  const canHideBar = isVideo && !minimized;
  const barOnScreen = !(canHideBar && barHidden);
  const hideBarRef = useRef<HTMLButtonElement>(null);
  const showBarRef = useRef<HTMLButtonElement | null>(null);
  const setShowBarRef = useCallback(
    (el: HTMLButtonElement | null) => {
      showBarRef.current = el;
      showBarBoxRef(el);
    },
    [showBarBoxRef]
  );
  const barToggled = useRef(false);
  const hideBar = () => {
    barToggled.current = true;
    setFocusPinned(false); // the focused control goes away with the bar
    setBarHidden(true);
  };
  const showBar = () => {
    barToggled.current = true;
    setBarHidden(false);
    controller.reveal();
  };
  // Keyboard focus follows the toggle: onto the handle when the bar hides, back to Hide when it shows.
  useEffect(() => {
    if (!barToggled.current) return;
    barToggled.current = false;
    (barHidden ? showBarRef : hideBarRef).current?.focus();
  }, [barHidden]);

  // Any pointer / keyboard activity keeps shown controls up; a key press also brings them back.
  useEffect(() => {
    const root = rootEl.current;
    // Minimized: the user is typing / clicking elsewhere in the app; none of that is call activity.
    if (!root || !isVideo || minimized) return;
    const onActivity = () => controller.activity();
    const onKey = () => controller.reveal();
    root.addEventListener('pointerdown', onActivity);
    root.addEventListener('pointermove', onActivity);
    window.addEventListener('keydown', onKey);
    return () => {
      root.removeEventListener('pointerdown', onActivity);
      root.removeEventListener('pointermove', onActivity);
      window.removeEventListener('keydown', onKey);
    };
  }, [controller, isVideo, minimized]);

  // A mouse click leaves focus on a control; drop it when the controls hide so a later Space / Enter
  // cannot press an invisible button.
  useEffect(() => {
    if (!controlsHidden) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active instanceof HTMLElement && controlsEl.current?.contains(active)) active.blur();
  }, [controlsHidden]);

  const onControlsFocus = (e: FocusEvent<HTMLElement>) => {
    if (focusPinsControls(e.target)) setFocusPinned(true);
  };
  const onControlsBlur = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusPinned(false);
  };

  // ── The visible call area (§1): the picture is never under the controls bar or the top strip ──
  // Video calls: the strip (name / time, Minimize) and the bar float over the call area; while they
  // are shown the main picture is fitted between them, and it grows into the space they free when
  // they hide. Voice calls: the bar is in flow below the stage; only the strip over a viewed share
  // is kept clear.
  const stripBottom = Math.max(stripSize.height, canMinimize ? minimizeBox.y + minimizeBox.height : 0);
  const liveInsets = isVideo
    ? mainAreaInsets({
        stripVisible: controlsVisible,
        stripBottom,
        safeAreaTop: safe.top,
        controlsVisible: controlsVisible && barOnScreen,
        controlsHeight: controlsSize.height,
        safeAreaBottom: safe.bottom,
      })
    : { top: showNameInStrip || canMinimize ? Math.max(0, stripBottom - safe.top) : 0, bottom: 0 };
  // While the bar is hidden its handle stays on screen: the picture keeps clear of it too.
  const handleArea: Rect | null = canHideBar && barHidden && showBarBox.width > 0 ? showBarBox : null;

  // ── Window sizes: each video whole, in a window of its own shape ────────────────────────────────
  const widgetMaxWidth = typeof window !== 'undefined' && window.innerWidth >= 640 ? 288 : WIDGET_MIN_WIDTH;
  const widgetMaxHeight =
    typeof window !== 'undefined' && window.innerHeight > 0
      ? Math.max(88, Math.min(WIDGET_VIDEO_MAX_HEIGHT, window.innerHeight - 230))
      : WIDGET_VIDEO_MAX_HEIGHT;
  // Minimized, the primary box's video part at its default size; it can be made bigger (round 4,
  // §2) while it shows a video or a shared screen. The controls under it keep their size.
  const widgetVideoBase = fitRect(mainAspect ?? 16 / 9, widgetMaxWidth, widgetMaxHeight);
  const primaryResizable = minimized && isVideo && mainShowsMedia;
  const primaryChrome = useRef<Size>({ width: 0, height: 0 });
  const primaryScale = mainShowsMedia ? clampToWidget(scaleOf('min:peer'), widgetVideoBase, primaryChrome.current) : 1;
  const primaryResize = useWindowResize({
    enabled: primaryResizable,
    scale: primaryScale,
    base: widgetVideoBase,
    clamp: (x) => clampToWidget(x, widgetVideoBase, primaryChrome.current),
    begin: () => {
      primaryChrome.current = { width: 0, height: Math.max(0, (rootEl.current?.offsetHeight ?? 0) - widgetVideo.height) };
      return widgetBoxStart('peer');
    },
    commit: (scale, start) =>
      setScale(
        'min:peer',
        widget.resize('peer', { scale, base: widgetVideoBase, chrome: primaryChrome.current, minWidth: WIDGET_MIN_WIDTH, start })
      ),
    telemetryValue: () => (viewingShare ? 'screen' : 'peer'),
    onPinchStart: () => widget.cancelDrag(),
  });
  // The root's ref (set up before this hook) hands the element over at mount: ctrl+scroll over the
  // minimized primary box resizes it.
  primaryResizeRef.current = primaryResize.ref;
  const primaryLiveScale = primaryResize.live?.scale ?? primaryScale;
  const widgetVideo: Size = {
    width: Math.round(widgetVideoBase.width * primaryLiveScale),
    height: Math.round(widgetVideoBase.height * primaryLiveScale),
  };
  const widgetWidth = mainShowsMedia ? Math.max(WIDGET_MIN_WIDTH, Math.round(widgetVideo.width)) : widgetMaxWidth;
  let sideBySidePair: [Size, Size] | null = null;
  const visible = fitVisibleArea(
    stage,
    liveInsets,
    unzoomedFeeds.side
      ? (area) => {
          const inner = { width: area.width - 2 * SIDE_BY_SIDE_PADDING, height: area.height - 2 * SIDE_BY_SIDE_PADDING };
          sideBySidePair = sideBySideSizes(inner, [mainAspect ?? 9 / 16, sideAspect ?? 1], SIDE_BY_SIDE_GAP);
          const [a, b] = sideBySidePair;
          return { width: a.width + SIDE_BY_SIDE_GAP + b.width, height: a.height };
        }
      : (area) => fitRect(mainAspect, area.width, area.height),
    handleArea
  );
  let fittedWindow: Size;
  let sideWindow: Size | null = null;
  if (minimized) {
    fittedWindow = widgetVideo;
  } else if (sideBySidePair) {
    [fittedWindow, sideWindow] = sideBySidePair;
  } else {
    fittedWindow = visible.size;
  }

  // ── Zoom / pan on the main video (full screen only) ─────────────────────────────────────────────
  // Zoomed in, the viewport is the WHOLE call area (the stage). The zoom's 1x picture is the fitted
  // picture as it was when the zoom began: the controls showing / hiding later never resize a
  // zoomed picture.
  const zoomEnabled = !minimized && mainShowsMedia;
  const wasZoomed = useRef(false);
  const zoomInsets = useRef(liveInsets);
  if (!wasZoomed.current) zoomInsets.current = { top: visible.top, bottom: visible.bottom };
  const zoomBase = fitRect(
    mainAspect,
    stage.width,
    Math.max(0, stage.height - zoomInsets.current.top - zoomInsets.current.bottom)
  );
  const main0 = unzoomedFeeds.main;
  const { zoom, handlers: zoomHandlers, consumeGestureClick } = useVideoZoom({
    enabled: zoomEnabled,
    gestureRef: stageEl,
    base: zoomBase,
    viewport: stage,
    resetKey: `${main0.kind}:${main0.kind === 'share' ? 'share' : main0.who}:${mainShapeEpoch}`,
  });
  const zoomed = zoomEnabled && isZoomed(zoom);
  wasZoomed.current = zoomed;
  // Zoomed, the shared screen takes the whole area: a camera shown beside it moves into its own
  // small window above the zoomed picture (back beside it on reset).
  const feeds: FeedAssignment<MediaStream> =
    zoomed && unzoomedFeeds.side
      ? { main: unzoomedFeeds.main, pip: unzoomedFeeds.pip, peerPip: unzoomedFeeds.side }
      : unzoomedFeeds;
  const mainWindow = zoomed ? zoomBase : fittedWindow;
  // Fitted (1x): the stage's padding keeps the picture inside the visible area. Zoomed: none, the
  // picture is centred on the whole call area (the zoom's origin).
  const stagePadding =
    !minimized && mainShowsMedia && !zoomed ? { paddingTop: visible.top, paddingBottom: visible.bottom } : undefined;

  // A click / tap anywhere on the call surface toggles the controls and the top strip (round 4, §4):
  // the video, the shared screen, the side-by-side pair, the letterbox around them, the captions.
  // Not a click on a control, a small window, a dialog or the "Show controls" handle, and not the
  // click that ended a pan / pinch.
  const onSurfaceClick = (e: MouseEvent<HTMLDivElement>) => {
    if (minimized || !isVideo) return; // the widget body (a button over the thumbnail) handles taps
    if (consumeGestureClick()) return;
    const target = e.target instanceof Element ? e.target : null;
    const hit = target?.closest(NO_TOGGLE_SELECTOR);
    if (hit && e.currentTarget.contains(hit)) return;
    const next = controller.toggle();
    if (next) trackUi(UiElement.CALL_CONTROLS_TOGGLE, { value: next });
  };

  // ── The small windows: their shapes, and where they sit ─────────────────────────────────────────
  const pipLongSide = rootSize.width >= WIDE_STAGE_MIN_WIDTH ? PIP_LONG_SIDE_WIDE : PIP_LONG_SIDE_PHONE;
  const pipShowsVideo = feeds.pip?.kind === 'video' || feeds.pip?.kind === 'share';
  const pipBase = pipSizeForAspect(pipShowsVideo ? pipAspect : null, pipLongSide);
  const peerPipBase = pipSizeForAspect(feeds.peerPip?.kind === 'video' ? peerPipAspect : null, pipLongSide);
  // Space the bar's handle takes at the bottom while the bar is hidden (small windows stay above it).
  const handleReserve = handleArea ? Math.max(0, rootSize.height - handleArea.y) : 0;
  const barShown = controlsVisible && barOnScreen;
  const captionsBottom = barShown ? Math.max(controlsSize.height, safe.bottom) : Math.max(safe.bottom, handleReserve);
  const areaLayout: Omit<PipLayout, 'pipWidth' | 'pipHeight'> = {
    stageWidth: rootSize.width,
    stageHeight: rootSize.height,
    margin: PIP_MARGIN,
    topInset: pipTopInset({
      stripVisible: controlsVisible && stripSize.height > 0,
      stripHeight: stripSize.height,
      safeAreaTop: safe.top,
    }),
    bottomInset: pipBottomInset({
      controlsVisible: barShown,
      controlsHeight: controlsSize.height,
      safeAreaBottom: Math.max(safe.bottom, handleReserve),
      captionsHeight: captionsSize.height,
    }),
    leftInset: safe.left,
    rightInset: safe.right,
    rtl: safe.rtl,
  };
  const measured = rootSize.width > 0 && rootSize.height > 0;
  // Two placements (§4), one per person: mine starts at the TOP-RIGHT, the other person's (whenever
  // their camera is in a small window: during a viewed share, or after a swap) at the BOTTOM-LEFT.
  // The swappable window uses the placement (and the size) of whoever it shows; the second window
  // during a share is always theirs. Two windows on screen never take each other's corner or overlap.
  const swapWindowWho: BigFeed = feeds.pip && feeds.pip.kind !== 'share' && feeds.pip.who === 'peer' ? 'peer' : 'self';
  // Each window can be made bigger (round 4, §2), up to 2.5x and never beyond the visible area.
  const pipRoom = windowRoom(areaLayout);
  const pipScale = clampWindowScale(scaleOf(`full:${swapWindowWho}`), pipBase, pipRoom);
  const peerPipScale = clampWindowScale(scaleOf('full:peer'), peerPipBase, pipRoom);
  /** A resized full-screen window settles: in its corner or anchored, clear of the other window. */
  const commitFullResize = (
    who: BigFeed,
    win: ReturnType<typeof useSmallWindowDrag>,
    base: Size,
    scale: number,
    start: ResizeStart,
    avoid: Rect | null
  ) => {
    const placement = win.placement;
    const result = settleResizedWindow({
      scale,
      base,
      area: areaLayout,
      avoid,
      positionAt: (size, layout) =>
        placement.kind === 'corner' ? pipCornerPosition(placement.corner, layout) : resizeAround(start.rect, size, start.anchor),
    });
    setScale(`full:${who}`, result.scale);
    if (result.settled) win.setPlacement(result.settled);
    else if (placement.kind === 'free') win.setPlacement({ kind: 'free', position: result.position });
  };
  const pipResize = useWindowResize({
    enabled: isVideo && !minimized && measured && Boolean(feeds.pip),
    scale: pipScale,
    base: pipBase,
    clamp: (x) => clampWindowScale(x, pipBase, pipRoom),
    begin: () => {
      const rect = { ...swapWindow.resting, ...pipSize };
      return { rect, anchor: resizeAnchor(rect, areaLayout) };
    },
    commit: (scale, start) =>
      commitFullResize(swapWindowWho, swapWindow, pipBase, scale, start, bothWindows ? peerRestingRef.current : null),
    telemetryValue: () => swapWindowWho,
    onPinchStart: () => swapWindow.cancel(),
  });
  const peerPipResize = useWindowResize({
    enabled: isVideo && !minimized && measured && Boolean(feeds.peerPip),
    scale: peerPipScale,
    base: peerPipBase,
    clamp: (x) => clampWindowScale(x, peerPipBase, pipRoom),
    begin: () => {
      const rect = { ...peerWindow.resting, ...peerPipSize };
      return { rect, anchor: resizeAnchor(rect, areaLayout) };
    },
    commit: (scale, start) => commitFullResize('peer', peerWindow, peerPipBase, scale, start, ownRect),
    telemetryValue: () => 'peer',
    onPinchStart: () => peerWindow.cancel(),
  });
  const pipSize = scaledWindowSize(pipBase, pipResize.live?.scale ?? pipScale);
  const peerPipSize = scaledWindowSize(peerPipBase, peerPipResize.live?.scale ?? peerPipScale);
  const selfLayout: PipLayout = { ...areaLayout, pipWidth: pipSize.width, pipHeight: pipSize.height };
  const peerSize = swapWindowWho === 'peer' ? pipSize : peerPipSize;
  const peerLayout: PipLayout = { ...areaLayout, pipWidth: peerSize.width, pipHeight: peerSize.height };
  const bothWindows = isVideo && !minimized && Boolean(feeds.pip) && Boolean(feeds.peerPip);
  const peerRestingRef = useRef<Rect | null>(null);
  const hintId = useId();
  // My window reports where it settled (call.self_view_move); a tap on it swaps the feeds.
  const ownWindow = useSmallWindowDrag(selfLayout, defaultFullScreenCorner('self', safe.rtl), {
    avoid: () => (bothWindows ? peerRestingRef.current : null),
    onSettled: (settled, l) =>
      trackUi(UiElement.CALL_SELF_VIEW_MOVE, { value: nearestScreenCorner(placementPosition(settled, l), l) }),
  });
  const ownRect: Rect | null = bothWindows ? { ...ownWindow.resting, ...pipSize } : null;
  // The other person's camera window. call.self_view_move is defined for MY window only, so its
  // moves are not reported (a gesture exemption). It gives way to mine if mine already sits there.
  const peerWindow = useSmallWindowDrag(peerLayout, defaultFullScreenCorner('peer', safe.rtl), {
    avoid: () => ownRect,
    yieldToOther: true,
  });
  peerRestingRef.current = bothWindows ? { ...peerWindow.resting, ...peerSize } : null;
  const swapWindow = swapWindowWho === 'peer' ? peerWindow : ownWindow;
  /** While a window is resized it grows from its anchor corner (kept inside the call area). */
  const resizingAt = (live: ReturnType<typeof useWindowResize>['live'], size: Size, layout: PipLayout): Point | null =>
    live ? clampPipPosition(resizeAround(live.start.rect, size, live.start.anchor), layout) : null;
  const pipPos = resizingAt(pipResize.live, pipSize, swapWindowWho === 'peer' ? peerLayout : selfLayout) ?? swapWindow.position;
  const peerPipPos = resizingAt(peerPipResize.live, peerPipSize, peerLayout) ?? peerWindow.position;
  const pipAnchor = pipResize.live?.start.anchor ?? resizeAnchor({ ...pipPos, ...pipSize }, areaLayout);
  const peerPipAnchor = peerPipResize.live?.start.anchor ?? resizeAnchor({ ...peerPipPos, ...peerPipSize }, areaLayout);
  const onPipClick = (e: MouseEvent<HTMLButtonElement>) => {
    // A drag or a resize ends with a click on the captured element; that is not a tap. Keyboard and
    // screen-reader activation (detail 0) always swap.
    const resized = pipResize.consumeResizeClick(e);
    if (swapWindow.consumeDragClick(e) || resized) return;
    if (e.target instanceof Element && e.target.closest('[data-resize-handle]')) return;
    if (!canSwap) return;
    const next = swapBigFeed(bigFeed);
    setBigFeed(next);
    trackUi(UiElement.CALL_VIDEO_SWAP, { value: next });
  };

  // ── Minimize / expand ───────────────────────────────────────────────────────────────────────────
  const minimizeRef = useRef<HTMLButtonElement | null>(null);
  const setMinimizeRef = useCallback(
    (el: HTMLButtonElement | null) => {
      minimizeRef.current = el;
      minimizeBoxRef(el);
    },
    [minimizeBoxRef]
  );
  const expandRef = useRef<HTMLButtonElement>(null);
  /** A minimized box's resting box and the corner that stays put while it is resized. */
  const widgetBoxStart = (box: WidgetBox) => ({
    rect: widget.rectOf(box) ?? { x: 0, y: 0, width: 0, height: 0 },
    anchor: widget.anchorOf(box),
  });
  // My camera's box while minimized (§5), and the other person's camera box while their screen is
  // the primary box (round 4, §1: shown with "Their video", one setting with the full screen).
  const minimizedSelfBase = pipSizeForAspect(selfAspect, MINIMIZED_SELF_LONG_SIDE);
  const minimizedSelfShown = minimized && isVideo && selfView.widget && localVideoOn && Boolean(localStream);
  const selfBoxScale = clampToWidget(scaleOf('min:self'), minimizedSelfBase);
  const selfBoxResize = useWindowResize({
    enabled: minimizedSelfShown,
    scale: selfBoxScale,
    base: minimizedSelfBase,
    clamp: (x) => clampToWidget(x, minimizedSelfBase),
    begin: () => widgetBoxStart('self'),
    commit: (scale, start) => setScale('min:self', widget.resize('self', { scale, base: minimizedSelfBase, start })),
    telemetryValue: () => 'self',
    onPinchStart: () => widget.cancelDrag(),
  });
  const minimizedSelfSize = scaledWindowSize(minimizedSelfBase, selfBoxResize.live?.scale ?? selfBoxScale);
  const minimizedCamShown = minimized && isVideo && Boolean(viewingShare) && peerVideo;
  const minimizedCamBase = pipSizeForAspect(peerVideoShown ? peerPipAspect : null, MINIMIZED_SELF_LONG_SIDE);
  const camBoxScale = clampToWidget(scaleOf('min:peerCam'), minimizedCamBase);
  const camBoxResize = useWindowResize({
    enabled: minimizedCamShown,
    scale: camBoxScale,
    base: minimizedCamBase,
    clamp: (x) => clampToWidget(x, minimizedCamBase),
    begin: () => widgetBoxStart('peerCam'),
    commit: (scale, start) => setScale('min:peerCam', widget.resize('peerCam', { scale, base: minimizedCamBase, start })),
    telemetryValue: () => 'peer',
    onPinchStart: () => widget.cancelDrag(),
  });
  const minimizedCamSize = scaledWindowSize(minimizedCamBase, camBoxResize.live?.scale ?? camBoxScale);
  const widgetResizing: WidgetResizing | null = primaryResize.live
    ? {
        box: 'peer',
        size: {
          width: widgetWidth,
          height: Math.round(widgetVideoBase.height * primaryResize.live.scale) + primaryChrome.current.height,
        },
        start: primaryResize.live.start,
      }
    : selfBoxResize.live
      ? { box: 'self', size: minimizedSelfSize, start: selfBoxResize.live.start }
      : camBoxResize.live
        ? { box: 'peerCam', size: minimizedCamSize, start: camBoxResize.live.start }
        : null;
  const widget = useWidgetPlacement(
    rootEl,
    minimized,
    safe,
    { size: minimizedSelfSize, shown: minimizedSelfShown },
    { size: minimizedCamSize, shown: minimizedCamShown },
    widgetResizing
  );
  const widgetAreaKey = JSON.stringify(widget.area);
  useEffect(() => {
    setWidgetArea((prev) => (prev && JSON.stringify(prev) === widgetAreaKey ? prev : (JSON.parse(widgetAreaKey) as typeof prev)));
  }, [widgetAreaKey]);
  // Keyboard focus follows the surface: into the widget on minimize, back to Minimize on expand.
  // (The control that had focus has just been removed, which would otherwise drop focus to <body>.)
  const wasMinimized = useRef(minimized);
  useEffect(() => {
    if (wasMinimized.current === minimized) return;
    wasMinimized.current = minimized;
    setFocusPinned(false);
    if (minimized) {
      expandRef.current?.focus();
    } else {
      controller.reveal(); // back from the widget: show the controls, then auto-hide as usual
      minimizeRef.current?.focus();
    }
  }, [minimized, controller]);
  const acceptShareFromWidget = () => {
    onAcceptScreenShare();
    // A shared screen is unreadable in the widget: accepting it from there opens the full call.
    onExpand?.();
  };
  // Minimized (§5): my own camera is a SEPARATE box (hidden by default), stacked directly above the
  // primary box until moved; while the other person shares their screen their camera gets a box of
  // its own next to mine (round 4, §1). They are portalled to <body> so they are positioned against
  // the screen, not inside the primary box. Drag anywhere, pinch / ctrl+scroll / the corner handle
  // to resize; a tap expands the call.
  const minimizedSelfPos = widget.selfPosition;
  const selfBoxAnchor = selfBoxResize.live?.start.anchor ?? widget.anchorOf('self');
  const minimizedSelfWindow =
    minimizedSelfShown && localStream && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={selfBoxResize.ref}
            className={`fixed z-[110] left-0 top-0 overflow-hidden rounded-xl border border-white/30 bg-neutral-800 shadow-2xl ${
              widget.dragging === 'self' || selfBoxResize.live
                ? ''
                : 'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-reduce:transition-none'
            }`}
            style={{
              width: minimizedSelfSize.width,
              height: minimizedSelfSize.height,
              transform: `translate3d(${minimizedSelfPos.x}px, ${minimizedSelfPos.y}px, 0)`,
            }}
            data-testid="call-widget-self"
            data-placement={placementLabel(widget.selfPlacement)}
          >
            <VideoTile
              stream={localStream}
              muted
              onAspect={onSelfAspect}
              className={`pointer-events-none w-full h-full object-contain ${localMirrored ? '-scale-x-100' : ''}`}
              label="Your video"
            />
            <button
              type="button"
              className="absolute inset-0 w-full h-full cursor-pointer touch-none select-none rounded-xl focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white"
              aria-label={`Your video. Return to the call with ${peerName}`}
              title="Return to call (drag to move, pinch or drag the corner to resize)"
              data-testid="call-widget-self-body"
              onPointerDown={(e) => {
                if (selfBoxResize.onWindowPointerDown(e)) return;
                widget.onSelfPointerDown(e);
              }}
              onClick={(e) => {
                const resized = selfBoxResize.consumeResizeClick(e);
                if (widget.consumeSelfDragClick(e) || resized) return;
                onExpand?.();
              }}
              {...trackProps(UiElement.CALL_EXPAND, { value: 'widget' })}
            />
            <ResizeHandle anchor={selfBoxAnchor} handlers={selfBoxResize.handleHandlers} />
          </div>,
          document.body
        )
      : null;
  const minimizedCamPos = widget.peerCamPosition;
  const camBoxAnchor = camBoxResize.live?.start.anchor ?? widget.anchorOf('peerCam');
  const minimizedCamWindow =
    minimizedCamShown && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={camBoxResize.ref}
            className={`fixed z-[110] left-0 top-0 overflow-hidden rounded-xl border border-white/30 bg-neutral-800 shadow-2xl ${
              widget.dragging === 'peerCam' || camBoxResize.live
                ? ''
                : 'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-reduce:transition-none'
            }`}
            style={{
              width: minimizedCamSize.width,
              height: minimizedCamSize.height,
              transform: `translate3d(${minimizedCamPos.x}px, ${minimizedCamPos.y}px, 0)`,
            }}
            data-testid="call-widget-peer-cam"
            data-placement={placementLabel(widget.peerCamPlacement)}
          >
            {peerVideoShown && remoteStream ? (
              <VideoTile
                stream={remoteStream}
                muted
                onAspect={onPeerPipAspect}
                className="pointer-events-none w-full h-full object-contain"
                label={`${peerName}'s video`}
              />
            ) : (
              <span className="pointer-events-none flex w-full h-full flex-col items-center justify-center gap-1 px-2">
                <span className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-lg font-semibold">
                  {peerName.charAt(0).toUpperCase()}
                </span>
              </span>
            )}
            <button
              type="button"
              className="absolute inset-0 w-full h-full cursor-pointer touch-none select-none rounded-xl focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white"
              aria-label={`${peerName}'s camera. Return to the call`}
              title="Return to call (drag to move, pinch or drag the corner to resize)"
              data-testid="call-widget-peer-cam-body"
              onPointerDown={(e) => {
                if (camBoxResize.onWindowPointerDown(e)) return;
                widget.onPeerCamPointerDown(e);
              }}
              onClick={(e) => {
                const resized = camBoxResize.consumeResizeClick(e);
                if (widget.consumePeerCamDragClick(e) || resized) return;
                onExpand?.();
              }}
              {...trackProps(UiElement.CALL_EXPAND, { value: 'widget' })}
            />
            <ResizeHandle anchor={camBoxAnchor} handlers={camBoxResize.handleHandlers} />
          </div>,
          document.body
        )
      : null;
  const primaryAnchor = primaryResize.live?.start.anchor ?? widget.anchorOf('peer');

  const pipLabel = feeds.pip && feeds.pip.kind !== 'share' && feeds.pip.who === 'peer' ? `${peerName}'s video` : 'Your video';
  const shareBanner = shareBannerText({ peerName, peerDevice, screenShareState, notice: screenShareNotice });

  const captionPanel =
    showCaptionControls && captions && (captionsOn || peerCaptioning || captions.lines.length > 0) ? (
      /*
        Live caption overlay (§12). In-memory only, dropped when the call ends (D9). Each line shows
        the translation as the main line with the original underneath, marked as on-device machine
        translation; an untranslatable pair shows the original with "Translation unavailable". No
        caption text is ever logged or sent to the backend — it only rode the E2EE control channel.
      */
      <div
        className="max-h-40 overflow-y-auto px-6 py-3 bg-black/50 text-sm space-y-1.5"
        aria-live="polite"
        aria-label="Live captions"
      >
        {captions.lines.length === 0 ? (
          <p className="text-white/50 text-xs">Listening…</p>
        ) : (
          captions.lines.slice(-6).map((line) => {
            const translated =
              line.translationState === 'done' && line.translatedText && line.translatedText !== line.text;
            return (
              <div key={`${line.source}:${line.seq}`} className="leading-snug">
                <span className="mr-2 text-[10px] uppercase tracking-wide text-white/40">
                  {line.source === 'local' ? 'You' : peerName}
                </span>
                <span className={line.final ? 'text-white' : 'text-white/70 italic'}>
                  {translated ? line.translatedText : line.text}
                </span>
                {translated && (
                  <span className="block pl-1 text-[11px] text-white/45">
                    {line.text}
                    <span className="ml-1 text-white/30">· Translated on your device · may be inaccurate</span>
                  </span>
                )}
                {line.translationState === 'unavailable' && (
                  <span className="block pl-1 text-[11px] text-white/35">Translation unavailable</span>
                )}
              </div>
            );
          })
        )}
      </div>
    ) : null;

  const selectedCameraId = cameraId ?? cameras[0]?.deviceId ?? '';

  return (
    <div
      ref={setRootRef}
      className={
        minimized
          ? // The other person's box, placed by useWidgetPlacement (bottom-trailing above the composer /
            // tab bar until dragged). z-[110] keeps it above app dialogs and the photo lightbox (z-[100]).
            `fixed z-[110] left-0 top-0 max-w-[calc(100vw-1.5rem)] flex flex-col overflow-hidden rounded-2xl border border-white/15 bg-neutral-900/95 text-white shadow-2xl backdrop-blur-md ${
              widget.dragging === 'peer' || primaryResize.live
                ? ''
                : 'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-reduce:transition-none'
            }`
          : `fixed inset-0 z-[100] flex flex-col overflow-hidden bg-neutral-950 text-white ${
              isVideo ? '' : 'pt-[env(safe-area-inset-top)]'
            }`
      }
      style={
        minimized
          ? { width: widgetWidth, transform: `translate3d(${widget.position.x}px, ${widget.position.y}px, 0)` }
          : undefined
      }
      role={minimized ? 'region' : 'dialog'}
      aria-modal={minimized ? undefined : 'true'}
      aria-label={
        minimized
          ? `Ongoing ${isVideo ? 'video' : 'voice'} call with ${peerName}`
          : `${isVideo ? 'Video' : 'Audio'} call with ${peerName}`
      }
      data-testid="call-surface"
      data-call-mode={minimized ? 'minimized' : 'full'}
      data-controls-visible={controlsVisible ? 'true' : 'false'}
      data-peer-video={peerVideo ? 'shown' : 'hidden'}
      data-controls-bar={barOnScreen ? 'shown' : 'hidden'}
      data-placement={
        minimized ? (widget.peerPlacement.kind === 'corner' ? widget.peerPlacement.corner : 'free') : undefined
      }
      onClick={onSurfaceClick}
      data-track-exempt="duplicate: a click on the call surface shows or hides the controls; call.controls_toggle is emitted via trackUi in the handler only when a user click toggles them (never for a control, a small window or the click that ended a gesture)."
    >
      {/* Reads env(safe-area-inset-*) for the small window's corner math. */}
      <div
        ref={safeAreaRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute top-0 left-0 w-0 h-0 overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      />

      <p className="sr-only" aria-live="polite">
        {stateLabel(state, media, reconnecting)}
      </p>

      {/* Main stage. Video calls: under the floating controls, each video whole in its own window; a
          tap toggles the controls, pinch / ctrl+wheel / drag zoom and pan, double-tap fits again. */}
      <div
        ref={setStageRef}
        className={
          minimized
            ? mainShowsMedia
              ? `pointer-events-none relative mx-auto shrink-0 flex items-center justify-center overflow-hidden bg-black ${
                  widgetVideo.width < widgetWidth ? 'mt-2 rounded-xl' : ''
                }`
              : 'hidden'
            : `${
                isVideo
                  ? 'absolute inset-0 z-0'
                  : 'relative flex-1 min-h-0 w-full'
              } flex items-center justify-center overflow-hidden motion-safe:transition-[padding] motion-safe:duration-300 motion-reduce:transition-none ${
                zoomEnabled ? 'touch-none' : ''
              }`
        }
        style={minimized && mainShowsMedia ? { width: widgetVideo.width, height: widgetVideo.height } : stagePadding}
        {...zoomHandlers}
        data-testid="call-stage"
        data-big-feed={feeds.main.kind === 'share' ? 'share' : feeds.main.who}
        data-layout={feeds.side ? 'side-by-side' : 'main'}
        data-visible-top={stagePadding ? String(visible.top) : undefined}
        data-visible-bottom={stagePadding ? String(visible.bottom) : undefined}
        data-track-exempt="gesture: pinch / ctrl+wheel / drag zoom and pan the main video and a double-tap fits it again; a finished zoom gesture or a reset emits call.video_zoom via trackUi (a click here toggles the controls through the surface's handler)."
      >
        {minimized && primaryResizable && (
          <ResizeHandle anchor={primaryAnchor} handlers={primaryResize.handleHandlers} />
        )}
        <MainView
          view={feeds.main}
          peerName={peerName}
          state={state}
          media={media}
          selfCameraOff={selfCameraOff}
          reconnecting={reconnecting}
          connectedAt={connectedSince}
          window={mainWindow}
          zoomed={zoomed}
          zoom={zoom}
          onAspect={onMainAspect}
        />
        {feeds.side && feeds.side.kind === 'video' && sideWindow && (
          <div
            className="relative shrink-0 overflow-hidden rounded-2xl bg-black"
            style={{ width: sideWindow.width, height: sideWindow.height, marginInlineStart: SIDE_BY_SIDE_GAP }}
            data-testid="call-side-window"
          >
            <VideoTile
              stream={feeds.side.stream}
              muted
              onAspect={onSideAspect}
              className="w-full h-full object-contain"
              label={`${peerName}'s video`}
            />
          </div>
        )}
      </div>

      {/* Connection outage over video / a shared screen: stays on screen (it does not hide with the
          controls) until media is back. Audio calls show it in the placeholder's status line. */}
      {!minimized && reconnecting && state === 'connected' && (isVideo || viewingShare) && (
        <div
          className="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3"
          style={{ top: 'calc(env(safe-area-inset-top) + 7.5rem)' }}
          data-testid="call-reconnecting"
          aria-hidden="true"
        >
          <p className="rounded-full bg-black/70 px-4 py-1.5 text-sm font-medium text-white shadow">Reconnecting…</p>
        </div>
      )}

      {/* The sharer's banner: waiting for the answer (with Cancel), the answer, or what is shared. */}
      {!minimized && shareBanner && (
        <div
          className="pointer-events-none absolute inset-x-0 z-40 flex justify-center px-3"
          style={{ top: 'calc(env(safe-area-inset-top) + 4.5rem)' }}
          data-testid="call-share-banner"
        >
          <div
            role="status"
            aria-live="polite"
            data-call-no-toggle=""
            className="pointer-events-auto flex max-w-[min(100%,calc(100vw-7.5rem))] sm:max-w-full items-center gap-3 rounded-full bg-black/75 py-1.5 ps-4 pe-1.5 text-sm text-white shadow"
          >
            <span className="min-w-0 truncate py-1 pe-2.5">{shareBanner}</span>
            {screenShareState === 'requesting' && onCancelScreenShare && (
              <button
                type="button"
                {...trackProps(UiElement.CALL_SCREEN_SHARE_CANCEL)}
                onClick={onCancelScreenShare}
                className="shrink-0 h-8 px-3 rounded-full bg-white/15 text-white text-sm font-semibold hover:bg-white/25 transition-colors cursor-pointer"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {/* Remote audio is always played by its own element, for audio and video calls alike. */}
      <RemoteAudio stream={remoteStream} />

      {/* Top strip: the peer's name and the call duration over their video. */}
      {!minimized && showNameInStrip && (
        <div
          ref={stripSizeRef}
          className={`pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col items-center gap-0.5 ${canMinimize ? 'px-16' : 'px-3'} pb-2 pt-[calc(env(safe-area-inset-top)+0.75rem)] ${FADE_TRANSITION} ${
            controlsHidden ? 'opacity-0 -translate-y-2 motion-reduce:translate-y-0' : 'opacity-100'
          }`}
          data-testid="call-top-strip"
        >
          <p className="max-w-full truncate text-sm font-medium text-white drop-shadow">{peerName}</p>
          {connectedSince !== null && !reconnecting && (
            <p className="text-xs tabular-nums text-white/80 drop-shadow" data-testid="call-duration">
              <CallDurationText connectedAt={connectedSince} />
            </p>
          )}
        </div>
      )}

      {/* Small window (video calls only): me by default, the peer after a swap. */}
      {isVideo && feeds.pip && (
        <button
          type="button"
          ref={pipResize.ref}
          className={`${minimized ? 'hidden ' : ''}absolute z-20 overflow-hidden rounded-xl border border-white/30 bg-neutral-800 shadow-lg touch-none select-none cursor-grab active:cursor-grabbing ${
            measured ? 'left-0 top-0' : 'top-[calc(env(safe-area-inset-top)+12px)] right-3'
          } ${swapWindow.dragging || pipResize.live ? '' : SNAP_TRANSITION}`}
          style={{
            width: pipSize.width,
            height: pipSize.height,
            ...(measured ? { transform: `translate3d(${pipPos.x}px, ${pipPos.y}px, 0)` } : {}),
          }}
          aria-label={pipLabel}
          aria-describedby={canSwap ? hintId : undefined}
          data-testid="call-pip"
          data-pip-corner={swapWindow.placement.kind === 'corner' ? swapWindow.placement.corner : 'free'}
          data-pip-feed={feeds.pip.kind === 'share' ? 'share' : feeds.pip.who}
          {...swapWindow.handlers}
          onPointerDown={(e) => {
            if (pipResize.onWindowPointerDown(e)) return;
            swapWindow.handlers.onPointerDown(e);
          }}
          onClick={onPipClick}
          data-track-exempt="continuous: dragging the small video window moves it (a pointer stream; where my own window settles is reported once as call.self_view_move via trackUi on release); a tap swaps the feeds and emits call.video_swap via trackUi in onClick."
        >
          <PipView view={feeds.pip} peerName={peerName} selfCameraOff={selfCameraOff} onAspect={onPipAspect} />
          {!minimized && measured && <ResizeHandle anchor={pipAnchor} handlers={pipResize.handleHandlers} />}
          {canSwap && (
            <span id={hintId} className="sr-only">
              Double-tap to swap
            </span>
          )}
        </button>
      )}

      {/* While a shared screen is viewed: the other person's camera in a small window of its own, next
          to mine (§2). Movable like mine; no tap action. */}
      {isVideo && !minimized && feeds.peerPip && (
        <div
          ref={peerPipResize.ref}
          role="group"
          aria-label={`${peerName}'s camera`}
          data-call-no-toggle=""
          className={`absolute z-20 overflow-hidden rounded-xl border border-white/30 bg-neutral-800 shadow-lg touch-none select-none cursor-grab active:cursor-grabbing ${
            measured ? 'left-0 top-0' : 'top-[calc(env(safe-area-inset-top)+12px)] left-3'
          } ${peerWindow.dragging || peerPipResize.live ? '' : SNAP_TRANSITION}`}
          style={{
            width: peerPipSize.width,
            height: peerPipSize.height,
            ...(measured ? { transform: `translate3d(${peerPipPos.x}px, ${peerPipPos.y}px, 0)` } : {}),
          }}
          data-testid="call-peer-pip"
          data-pip-corner={peerWindow.placement.kind === 'corner' ? peerWindow.placement.corner : 'free'}
          data-pip-feed={feeds.peerPip.kind === 'share' ? 'share' : feeds.peerPip.who}
          {...peerWindow.handlers}
          onPointerDown={(e) => {
            if (peerPipResize.onWindowPointerDown(e)) return;
            peerWindow.handlers.onPointerDown(e);
          }}
          data-track-exempt="gesture: dragging the other person's camera window only moves it on screen; call.self_view_move is defined for the viewer's own window, so this window's moves are not reported. Resizing it reports call.window_resize via trackUi."
        >
          <PipView view={feeds.peerPip} peerName={peerName} selfCameraOff={selfCameraOff} onAspect={onPeerPipAspect} />
          {measured && <ResizeHandle anchor={peerPipAnchor} handlers={peerPipResize.handleHandlers} />}
        </div>
      )}

      {/* Incoming screen-share request (§11.5: the receiver must accept each share). */}
      {!minimized && screenRequest && (
        <div
          className="absolute z-40 left-1/2 -translate-x-1/2 bg-surface-card text-text rounded-xl shadow-2xl p-4 w-[calc(100%-2rem)] max-w-xs text-center"
          style={{ bottom: (controlsSize.height || 84) + 12 }}
          role="dialog"
          aria-label="Screen share request"
          data-testid="call-share-request"
          data-call-no-toggle=""
        >
          <p className="text-sm font-medium">{peerName} wants to share their screen</p>
          <p className="mt-1 text-xs text-text-muted">You'll see their screen; they can stop any time.</p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              {...trackProps(UiElement.CALL_SCREEN_SHARE_RESPOND, { value: 'decline' })}
              onClick={onDeclineScreenShare}
              className="flex-1 h-10 rounded-lg bg-surface-hover text-text font-semibold hover:bg-surface transition-colors cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              {...trackProps(UiElement.CALL_SCREEN_SHARE_RESPOND, { value: 'accept' })}
              onClick={onAcceptScreenShare}
              className="flex-1 h-10 rounded-lg bg-accent text-white font-semibold hover:opacity-90 transition-colors cursor-pointer"
            >
              Accept
            </button>
          </div>
        </div>
      )}

      {/* Captions: in flow above the controls on audio calls; floating above them on video calls
          (they stay on screen when the controls hide). */}
      {!minimized &&
        captionPanel &&
        (isVideo ? (
          <div
            ref={captionsSizeRef}
            className="absolute inset-x-0 z-10 motion-safe:transition-[bottom] motion-safe:duration-300 motion-reduce:transition-none"
            style={{ bottom: captionsBottom }}
          >
            {captionPanel}
          </div>
        ) : (
          <div className="shrink-0">{captionPanel}</div>
        ))}

      {minimized && (
        <MinimizedCallPanel
          peerName={peerName}
          isVideo={isVideo}
          statusFallback={stateLabel(state, media)}
          connectedAt={connectedSince}
          reconnecting={reconnecting && state === 'connected'}
          muted={muted}
          showAvatar={!mainShowsMedia}
          screenShareState={screenShareState}
          screenRequest={screenRequest}
          shareBanner={shareBanner}
          selfViewVisible={isVideo && onSetSelfView ? selfView.widget : undefined}
          peerVideoVisible={isVideo && onSetPeerVideo ? peerVideo : undefined}
          expandRef={expandRef}
          onToggleMute={onToggleMute}
          onToggleSelfView={onSetSelfView ? () => onSetSelfView('widget', !selfView.widget) : undefined}
          onTogglePeerVideo={onSetPeerVideo ? () => onSetPeerVideo(!peerVideo) : undefined}
          onHangup={onHangup}
          onExpand={() => onExpand?.()}
          onAcceptScreenShare={acceptShareFromWidget}
          onDeclineScreenShare={onDeclineScreenShare}
          onCancelScreenShare={onCancelScreenShare}
          onBodyPointerDown={(e) => {
            if (primaryResize.onWindowPointerDown(e)) return;
            widget.onPeerPointerDown(e);
          }}
          consumeDragClick={(e) => {
            const resized = primaryResize.consumeResizeClick(e);
            return widget.consumePeerDragClick(e) || resized;
          }}
        />
      )}
      {minimizedCamWindow}
      {minimizedSelfWindow}

      {/* Minimize: collapse to the floating widget and keep using the app during the call. Fades
          with the video-call controls; reachable by keyboard while they are hidden. */}
      {!minimized && canMinimize && (
        <button
          ref={setMinimizeRef}
          type="button"
          onClick={() => onMinimize?.()}
          onFocus={onControlsFocus}
          onBlur={onControlsBlur}
          aria-label="Minimize call"
          title="Minimize call (keep chatting)"
          data-testid="call-minimize"
          {...trackProps(UiElement.CALL_MINIMIZE)}
          className={`absolute z-30 top-[calc(env(safe-area-inset-top)+0.75rem)] start-3 w-11 h-11 shrink-0 flex items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-md hover:bg-white/25 transition-colors cursor-pointer ${FADE_TRANSITION} ${
            controlsHidden ? 'opacity-0 -translate-y-2 motion-reduce:translate-y-0 pointer-events-none' : 'opacity-100'
          }`}
        >
          <Minimize2 className="w-5 h-5" />
        </button>
      )}

      {/* Controls. Wraps onto a second row on narrow phones instead of spilling off both edges
          (a centred, non-wrapping row pushed Mute and Hang up off-screen at 360 px). On video calls
          they float translucently over the video and fade away once it is showing; hidden controls
          take no taps (the tap reaches the video and shows them) but stay reachable by keyboard and
          screen reader (focus brings them back). */}
      {/* The controls bar is hidden by the viewer (§1): this small handle, always on screen, brings it
          back. The picture and the small windows keep clear of it. */}
      {canHideBar && barHidden && (
        <button
          ref={setShowBarRef}
          type="button"
          onClick={showBar}
          aria-label="Show call controls"
          title="Show call controls"
          data-testid="call-show-controls"
          {...trackProps(UiElement.CALL_CONTROLS_BAR, { value: 'on' })}
          className="absolute z-30 bottom-[max(0.75rem,env(safe-area-inset-bottom))] end-3 h-10 shrink-0 flex items-center gap-1.5 rounded-full bg-black/60 ps-3 pe-4 text-sm font-medium text-white shadow-lg backdrop-blur-md hover:bg-black/75 transition-colors cursor-pointer"
        >
          <ChevronUp className="w-5 h-5" aria-hidden="true" />
          Show controls
        </button>
      )}

      {!minimized && barOnScreen && (
        <div
          ref={setControlsRef}
          onFocus={onControlsFocus}
          onBlur={onControlsBlur}
          data-testid="call-controls"
          data-call-no-toggle=""
          className={
            isVideo
              ? `absolute inset-x-0 bottom-0 z-30 flex flex-wrap items-center justify-center gap-2 sm:gap-3 px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:pt-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-black/40 backdrop-blur-md ${FADE_TRANSITION} ${
                  controlsHidden ? 'opacity-0 translate-y-4 motion-reduce:translate-y-0 pointer-events-none' : 'opacity-100'
                }`
              : 'shrink-0 w-full flex flex-wrap items-center justify-center gap-2 sm:gap-3 px-3 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-6 bg-black/40'
          }
        >
          <ControlButton
            onClick={onToggleMute}
            active={muted}
            label={muted ? 'Unmute microphone' : 'Mute microphone'}
            trackId={UiElement.CALL_MUTE}
            trackValue={muted ? 'off' : 'on'}
          >
            {muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
          </ControlButton>

          {isVideo && (
            <ControlButton
              onClick={onToggleCamera}
              active={cameraOff}
              label={cameraOff ? 'Turn camera on' : 'Turn camera off'}
              trackId={UiElement.CALL_CAMERA}
              trackValue={cameraOff ? 'on' : 'off'}
            >
              {cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
            </ControlButton>
          )}

          {/* Camera choice (§8): only with more than one camera. A menu_item: the position rides as
              the telemetry index, never the camera's name. */}
          {isVideo && cameras.length > 1 && onSelectCamera && (
            <label className="relative flex items-center" title="Camera">
              <span className="sr-only">Camera</span>
              <SwitchCamera className="pointer-events-none absolute left-2 w-5 h-5 text-white/70" aria-hidden="true" />
              <select
                value={selectedCameraId}
                onChange={(e) => {
                  const index = cameras.findIndex((c) => c.deviceId === e.target.value);
                  if (index >= 0) trackUi(UiElement.CALL_CAMERA_SELECT, { index });
                  onSelectCamera(e.target.value);
                }}
                aria-label="Camera"
                data-testid="call-camera-select"
                className="h-12 sm:h-14 max-w-[9rem] sm:max-w-[12rem] truncate pl-9 pr-3 rounded-full bg-white/15 text-white text-sm outline-none cursor-pointer hover:bg-white/25 transition-colors appearance-none"
              >
                {cameras.map((camera, i) => (
                  <option key={camera.deviceId} value={camera.deviceId} className="text-neutral-900">
                    {camera.label || `Camera ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* My own video on this screen (§6): shown by default, remembered for the call. */}
          {isVideo && onSetSelfView && (
            <ControlButton
              onClick={() => onSetSelfView('full', !selfView.full)}
              active={!selfView.full}
              label={selfView.full ? 'Hide my video' : 'Show my video'}
              trackId={UiElement.CALL_SELF_VIEW}
              trackValue={selfView.full ? 'off' : 'on'}
            >
              {selfView.full ? <UserRound className="w-6 h-6" /> : <UserRoundX className="w-6 h-6" />}
            </ControlButton>
          )}

          {/* The other person's video (§5): one setting for this screen and the minimized windows. */}
          {isVideo && onSetPeerVideo && (
            <ControlButton
              onClick={() => onSetPeerVideo(!peerVideo)}
              active={!peerVideo}
              label={peerVideo ? `Hide ${peerName}'s video` : `Show ${peerName}'s video`}
              trackId={UiElement.CALL_PEER_VIDEO}
              trackValue={peerVideo ? 'off' : 'on'}
            >
              {peerVideo ? <Eye className="w-6 h-6" /> : <EyeOff className="w-6 h-6" />}
            </ControlButton>
          )}

          {canSendScreen && screenShareState !== 'receiving' &&
            (screenShareState === 'requesting' && onCancelScreenShare ? (
              <ControlButton
                onClick={onCancelScreenShare}
                active
                label="Cancel the screen share request"
                trackId={UiElement.CALL_SCREEN_SHARE_CANCEL}
              >
                <MonitorX className="w-6 h-6" />
              </ControlButton>
            ) : (
              <ControlButton
                onClick={sharing ? onStopScreenShare : onStartScreenShare}
                active={sharing}
                disabled={screenShareState === 'picking' || screenShareState === 'requesting'}
                label={sharing ? 'Stop sharing your screen' : 'Share your screen'}
                trackId={UiElement.CALL_SCREEN_SHARE}
                trackValue={sharing ? 'off' : 'on'}
              >
                {sharing ? <MonitorX className="w-6 h-6" /> : <MonitorUp className="w-6 h-6" />}
              </ControlButton>
            ))}

          {screenShareState === 'receiving' && (
            <ControlButton
              onClick={onStopScreenShare}
              active
              label="Stop viewing the shared screen"
              trackId={UiElement.CALL_SCREEN_SHARE}
              trackValue="off"
            >
              <MonitorX className="w-6 h-6" />
            </ControlButton>
          )}

          {showCaptionControls && (
            <>
              <ControlButton
                onClick={captionsOn ? onDisableCaptions : onEnableCaptions}
                active={captionsOn}
                disabled={Boolean(captionDisabledReason)}
                label={
                  captionDisabledReason
                    ? `Live captions unavailable: ${captionDisabledReason}`
                    : captionsOn
                      ? 'Turn live captions off'
                      : 'Turn live captions on'
                }
                trackId={UiElement.CALL_CAPTIONS}
                trackValue={captionsOn ? 'off' : 'on'}
              >
                {captionsOn ? <Captions className="w-6 h-6" /> : <CaptionsOff className="w-6 h-6" />}
              </ControlButton>

              {/* Target-language menu (§12.5 / D12). A menu_item: telemetry records that a language was
                  picked, never which one (a language choice is personal) and never caption text. The
                  on-device engine decides availability. */}
              <label className="relative flex items-center" title="Caption language">
                <span className="sr-only">Caption translation language</span>
                <Languages className="pointer-events-none absolute left-2 w-5 h-5 text-white/70" aria-hidden="true" />
                <select
                  value={captions ? baseSubtag(captions.targetLang) : 'en'}
                  onChange={(e) => {
                    trackUi(UiElement.CALL_CAPTION_LANGUAGE_SELECT);
                    onSelectCaptionLanguage(e.target.value);
                  }}
                  aria-label="Caption translation language"
                  className="h-12 sm:h-14 max-w-[9rem] sm:max-w-none truncate pl-9 pr-3 rounded-full bg-white/15 text-white text-sm outline-none cursor-pointer hover:bg-white/25 transition-colors appearance-none"
                >
                  {CAPTION_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code} className="text-neutral-900">
                      {lang.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          <button
            type="button"
            {...trackProps(UiElement.CALL_END)}
            onClick={onHangup}
            className="w-12 h-12 sm:w-14 sm:h-14 shrink-0 flex items-center justify-center rounded-full bg-red-500 text-white hover:bg-red-600 transition-colors cursor-pointer"
            aria-label="Hang up"
          >
            <PhoneOff className="w-6 h-6" />
          </button>

          {/* Hide the whole bar (§1) to see more of the picture; the handle brings it back. */}
          {canHideBar && (
            <ControlButton
              buttonRef={hideBarRef}
              onClick={hideBar}
              label="Hide call controls"
              trackId={UiElement.CALL_CONTROLS_BAR}
              trackValue="off"
            >
              <ChevronDown className="w-6 h-6" />
            </ControlButton>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The big area: the shared screen or a video (peer or me), whole, in a window of its own shape with
 * the viewer's zoom applied; or the peer's / my placeholder. The share and video cases render the
 * same element tree, so the <video> is never remounted when what it shows changes.
 */
function MainView({
  view,
  peerName,
  state,
  media,
  selfCameraOff,
  reconnecting,
  connectedAt,
  window: windowSize,
  zoomed,
  zoom,
  onAspect,
}: {
  view: FeedView<MediaStream>;
  peerName: string;
  state: CallSessionState;
  media: CallMedia;
  selfCameraOff: boolean;
  reconnecting: boolean;
  connectedAt: number | null;
  window: Size;
  /** Zoomed in: the picture may spill out of its fitted window over the whole call area (§1). */
  zoomed: boolean;
  zoom: ZoomState;
  onAspect: (aspect: number | null) => void;
}) {
  if (view.kind === 'share' || view.kind === 'video') {
    const sized = windowSize.width > 0 && windowSize.height > 0;
    const mirrored = view.kind === 'video' && view.mirrored;
    return (
      <div
        // Fitted: the window clips its picture. Zoomed: the stage (the whole call area) clips it.
        className={`relative shrink-0 ${zoomed ? 'overflow-visible' : 'overflow-hidden motion-safe:transition-[width,height] motion-safe:duration-300 motion-reduce:transition-none'}`}
        style={sized ? { width: windowSize.width, height: windowSize.height } : { width: '100%', height: '100%' }}
        data-testid="call-main-window"
        data-zoom={zoom.scale.toFixed(2)}
        data-zoom-viewport={zoomed ? 'full' : 'window'}
      >
        <div
          className="w-full h-full"
          data-testid="call-main-picture"
          style={
            zoom.scale !== 1 || zoom.x !== 0 || zoom.y !== 0
              ? { transform: `translate3d(${zoom.x}px, ${zoom.y}px, 0) scale(${zoom.scale})`, transformOrigin: 'center' }
              : undefined
          }
        >
          <VideoTile
            stream={view.stream}
            muted
            onAspect={onAspect}
            className={`w-full h-full object-contain ${mirrored ? '-scale-x-100' : ''}`}
            label={
              view.kind === 'share'
                ? `${peerName}'s shared screen`
                : view.who === 'self'
                  ? 'Your video'
                  : `${peerName}'s video`
            }
          />
        </div>
      </div>
    );
  }
  if (view.who === 'self') {
    return (
      <div className="flex flex-col items-center gap-3 px-6 text-center text-white/70">
        {selfCameraOff ? (
          <VideoOff className="w-12 h-12" aria-hidden="true" />
        ) : (
          <Video className="w-12 h-12" aria-hidden="true" />
        )}
        <p className="text-sm">{selfCameraOff ? 'Your camera is off' : 'Starting your camera…'}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-4 px-6 text-center" data-testid="call-peer-placeholder">
      <div className="w-28 h-28 rounded-full bg-white/10 flex items-center justify-center text-4xl font-semibold">
        {peerName.charAt(0).toUpperCase()}
      </div>
      <p className="text-xl font-medium break-words max-w-full">{peerName}</p>
      {view.hidden && (
        <p className="-mt-2 flex items-center gap-1.5 text-sm text-white/50" data-testid="call-peer-video-hidden">
          <EyeOff className="w-4 h-4" aria-hidden="true" />
          Video hidden
        </p>
      )}
      <p className="text-sm text-white/60 tabular-nums" data-testid="call-status">
        {connectedAt !== null && !reconnecting ? (
          <CallDurationText connectedAt={connectedAt} />
        ) : (
          stateLabel(state, media, reconnecting)
        )}
      </p>
    </div>
  );
}

/** The small window's content: a video, whole (mirrored only for my user-facing camera), or a fallback. */
function PipView({
  view,
  peerName,
  selfCameraOff,
  onAspect,
}: {
  view: FeedView<MediaStream>;
  peerName: string;
  selfCameraOff: boolean;
  onAspect: (aspect: number | null) => void;
}) {
  if (view.kind === 'share' || view.kind === 'video') {
    const mirrored = view.kind === 'video' && view.mirrored;
    return (
      <VideoTile
        stream={view.stream}
        muted
        onAspect={onAspect}
        className={`pointer-events-none w-full h-full object-contain ${mirrored ? '-scale-x-100' : ''}`}
        label={view.kind === 'video' && view.who === 'peer' ? `${peerName}'s video` : 'Your video'}
      />
    );
  }
  if (view.who === 'self') {
    return (
      <span className="pointer-events-none flex w-full h-full items-center justify-center text-white/70">
        {selfCameraOff && <VideoOff className="w-8 h-8" aria-hidden="true" data-testid="pip-camera-off" />}
      </span>
    );
  }
  return (
    <span className="pointer-events-none flex w-full h-full flex-col items-center justify-center gap-1.5 px-2">
      <span className="w-14 h-14 rounded-full bg-white/10 flex items-center justify-center text-2xl font-semibold">
        {peerName.charAt(0).toUpperCase()}
      </span>
      <span className="max-w-full truncate text-xs font-medium text-white/80">{peerName}</span>
    </span>
  );
}

function ControlButton({
  buttonRef,
  onClick,
  active,
  disabled,
  label,
  trackId,
  trackValue,
  children,
}: {
  buttonRef?: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  label: string;
  trackId: UiElementId;
  trackValue?: string;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      {...trackProps(trackId, trackValue !== undefined ? { value: trackValue } : {})}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`w-12 h-12 sm:w-14 sm:h-14 shrink-0 flex items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
        active ? 'bg-white text-neutral-900' : 'bg-white/15 text-white hover:bg-white/25'
      }`}
    >
      {children}
    </button>
  );
}
