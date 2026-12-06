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
import {
  Captions,
  CaptionsOff,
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
  DEFAULT_PIP_CORNER,
  DEFAULT_SELF_VIEW,
  PIP_MARGIN,
  WIDE_STAGE_MIN_WIDTH,
  aspectShapeChanged,
  assignFeeds,
  clampPipPosition,
  controlsMayAutoHide,
  fitRect,
  isTapGesture,
  nearestScreenCorner,
  pipBottomInset,
  pipSizeForAspect,
  pipTopInset,
  placementPosition,
  settlePlacement,
  shareLayoutFor,
  shouldMirrorLocal,
  sideBySideSizes,
  swapBigFeed,
  videoAspect,
  type BigFeed,
  type ControlsTimer,
  type FeedView,
  type PipLayout,
  type PipPlacement,
  type Point,
  type SelfViewPrefs,
  type Size,
  type ZoomState,
} from '../../lib/call-video-layout';
import { CallDurationText, MinimizedCallPanel, useWidgetPlacement } from './MinimizedCallWidget';
import { useVideoZoom } from './useVideoZoom';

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

/** Show / hide state of the controls, driven by {@link ControlsVisibilityController}. */
function useControlsVisibility(allowed: boolean, timer?: ControlsTimer) {
  const [visible, setVisible] = useState(true);
  const [controller] = useState(() => new ControlsVisibilityController({ onChange: setVisible, timer }));
  useEffect(() => {
    controller.setAllowed(allowed);
  }, [controller, allowed]);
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

/** Long side of the small window: larger on a desktop-sized call screen. */
const PIP_LONG_SIDE_PHONE = 150;
const PIP_LONG_SIDE_WIDE = 180;
/** Space around (and between) the two windows of a side-by-side screen share. */
const SIDE_BY_SIDE_PADDING = 16;
const SIDE_BY_SIDE_GAP = 16;
/** The widget's video area fits in this box; the widget is never narrower than its controls. */
const WIDGET_VIDEO_MAX_HEIGHT = 220;
const WIDGET_MIN_WIDTH = 208;
/** Long side of my own video inside the widget. */
const WIDGET_SELF_LONG_SIDE = 72;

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
 * the space it has, and the viewer can zoom (pinch, trackpad pinch / ctrl+wheel, +/-; 1x-4x), pan and
 * double-tap back to fit. My own camera shows in a small window of its own shape (it can be hidden);
 * tapping the window swaps the two feeds, dragging moves it anywhere and it snaps to a corner when
 * dropped near one. Once the peer's video is showing, the controls and the top strip hide after a
 * few seconds without interaction and a tap on the video toggles them. A received screen share gets
 * the main area with the sharer's camera in the small window, or, on a wide screen, a portrait share
 * sits side by side with their camera.
 *
 * MINIMIZE: once the call is ringing, connecting or connected, a Minimize control collapses the
 * surface into a small floating widget (name, duration, a live view of the peer's video or shared
 * screen in its own shape, Mute / my video / Expand / End) so the rest of the app stays usable during
 * the call. It can be dragged anywhere (snapping to corners) and always stays above the chat composer
 * / tab bar. It is the SAME component instance with the SAME root: the main <video> and the remote
 * <audio> stay mounted and only the layout changes, so minimizing never re-binds media, renegotiates
 * or interrupts audio. While minimized the root is a plain labelled region (no aria-modal, nothing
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
  const [safeAreaRef, safe] = useSafeArea();
  const rootEl = useRef<HTMLDivElement | null>(null);
  const stageEl = useRef<HTMLDivElement | null>(null);
  const controlsEl = useRef<HTMLDivElement | null>(null);
  const mainWindowEl = useRef<HTMLDivElement | null>(null);
  const setRootRef = useCallback(
    (el: HTMLDivElement | null) => {
      rootEl.current = el;
      rootSizeRef(el);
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
  const [selfAspect, setSelfAspect] = useState<number | null>(null);
  const onSelfAspect = useCallback((aspect: number | null) => {
    if (aspect !== null) setSelfAspect(aspect);
  }, []);

  // ── Which feed is big, which is small (swap moves renderers only, never media) ──────────────────
  const [bigFeed, setBigFeed] = useState<BigFeed>('peer');
  const localVideoTrack = localStream?.getVideoTracks?.()[0];
  const localVideoOn = Boolean(localVideoTrack) && !cameraOff;
  // Camera off (or the stream came up without video): show the camera-off icon. Before the camera
  // has started at all the self view is an empty tile.
  const selfCameraOff = cameraOff || Boolean(localStream && !localVideoTrack);
  const localMirrored = shouldMirrorLocal(localVideoTrack?.getSettings?.().facingMode);
  const canSwap = isVideo && !viewingShare && selfView.full;
  const shareLayout =
    !minimized && viewingShare
      ? shareLayoutFor({
          stageWidth: stage.width,
          stageHeight: stage.height,
          shareAspect: mainAspect,
          peerVideoLive: isVideo && remoteVideoLive,
        })
      : 'main';
  const feeds = assignFeeds<MediaStream>({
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
    shareLayout,
  });
  const mainShowsMedia = feeds.main.kind === 'share' || feeds.main.kind === 'video';

  // ── Window sizes: each video whole, in a window of its own shape ────────────────────────────────
  const widgetMaxWidth = typeof window !== 'undefined' && window.innerWidth >= 640 ? 288 : 240;
  const widgetVideo = fitRect(mainAspect ?? 16 / 9, widgetMaxWidth, WIDGET_VIDEO_MAX_HEIGHT);
  const widgetWidth = mainShowsMedia ? Math.max(WIDGET_MIN_WIDTH, Math.round(widgetVideo.width)) : widgetMaxWidth;
  let mainWindow: Size;
  let sideWindow: Size | null = null;
  if (minimized) {
    mainWindow = widgetVideo;
  } else if (feeds.side) {
    const area = {
      width: stage.width - 2 * SIDE_BY_SIDE_PADDING,
      height: stage.height - 2 * SIDE_BY_SIDE_PADDING,
    };
    [mainWindow, sideWindow] = sideBySideSizes(area, [mainAspect ?? 9 / 16, sideAspect ?? 1], SIDE_BY_SIDE_GAP);
  } else {
    mainWindow = fitRect(mainAspect, stage.width, stage.height);
  }

  // ── Zoom / pan on the main video (full screen only) ─────────────────────────────────────────────
  const zoomEnabled = !minimized && mainShowsMedia;
  const { zoom, handlers: zoomHandlers, consumeGestureClick } = useVideoZoom({
    enabled: zoomEnabled,
    windowRef: mainWindowEl,
    gestureRef: stageEl,
    windowSize: mainWindow.width > 0 ? mainWindow : stage,
    resetKey: `${feeds.main.kind}:${feeds.main.kind === 'share' ? 'share' : feeds.main.who}:${mainShapeEpoch}`,
  });

  // ── Controls visibility ───────────────────────────────────────────────────────────────────────
  const [focusPinned, setFocusPinned] = useState(false);
  const autoHideAllowed = controlsMayAutoHide({
    isVideo,
    state,
    peerVideoShowing: remoteVideoLive,
    screenShareState,
    screenRequestOpen: Boolean(screenRequest),
    focusWithinControls: focusPinned,
    // Browsers do not expose whether a screen reader is running; keyboard / screen-reader focus in
    // the controls pins them instead (focusPinned), and hidden controls stay in the a11y tree.
    screenReaderActive: false,
  });
  const { visible: controlsVisible, controller } = useControlsVisibility(autoHideAllowed, controlsTimer);
  const controlsHidden = isVideo && !controlsVisible;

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

  const onStageTap = () => {
    if (minimized) return; // the widget body (a button over the thumbnail) handles taps
    if (consumeGestureClick()) return; // the click that ended a pan / pinch
    const next = controller.toggle();
    if (next) trackUi(UiElement.CALL_CONTROLS_TOGGLE, { value: next });
  };

  const onControlsFocus = (e: FocusEvent<HTMLDivElement>) => {
    if (focusPinsControls(e.target)) setFocusPinned(true);
  };
  const onControlsBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusPinned(false);
  };

  // ── The small window: its shape, and where it sits ─────────────────────────────────────────────
  const pipShowsVideo = feeds.pip?.kind === 'video' || feeds.pip?.kind === 'share';
  const pipSize = pipSizeForAspect(
    pipShowsVideo ? pipAspect : null,
    rootSize.width >= WIDE_STAGE_MIN_WIDTH ? PIP_LONG_SIDE_WIDE : PIP_LONG_SIDE_PHONE
  );
  const captionsBottom = controlsVisible ? Math.max(controlsSize.height, safe.bottom) : safe.bottom;
  const layout: PipLayout = {
    stageWidth: rootSize.width,
    stageHeight: rootSize.height,
    pipWidth: pipSize.width,
    pipHeight: pipSize.height,
    margin: PIP_MARGIN,
    topInset: pipTopInset({
      stripVisible: controlsVisible && stripSize.height > 0,
      stripHeight: stripSize.height,
      safeAreaTop: safe.top,
    }),
    bottomInset: pipBottomInset({
      controlsVisible,
      controlsHeight: controlsSize.height,
      safeAreaBottom: safe.bottom,
      captionsHeight: captionsSize.height,
    }),
    leftInset: safe.left,
    rightInset: safe.right,
    rtl: safe.rtl,
  };
  const measured = rootSize.width > 0 && rootSize.height > 0;

  // Drag to move it anywhere (snaps to a corner when dropped near one), tap to swap.
  const hintId = useId();
  const [pipPlacement, setPipPlacement] = useState<PipPlacement>({ kind: 'corner', corner: DEFAULT_PIP_CORNER });
  const [dragPos, setDragPos] = useState<Point | null>(null);
  const drag = useRef<{ id: number; startX: number; startY: number; origin: Point; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const pipPos = dragPos ?? placementPosition(pipPlacement, layout);

  const dropPosition = (d: NonNullable<typeof drag.current>, e: PointerEvent<HTMLElement>): Point =>
    clampPipPosition({ x: d.origin.x + e.clientX - d.startX, y: d.origin.y + e.clientY - d.startY }, layout);

  const onPipPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation(); // the stage's zoom / pan must not see a press on the small window
    suppressClick.current = false;
    drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origin: pipPos, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPipPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && isTapGesture(e.clientX - d.startX, e.clientY - d.startY)) return;
    d.moved = true;
    setDragPos(dropPosition(d, e));
  };
  const onPipPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) return; // a tap: the click handler swaps
    suppressClick.current = true;
    const settled = settlePlacement(dropPosition(d, e), layout);
    setPipPlacement(settled);
    setDragPos(null);
    trackUi(UiElement.CALL_SELF_VIEW_MOVE, { value: nearestScreenCorner(placementPosition(settled, layout), layout) });
  };
  const onPipPointerCancel = () => {
    drag.current = null;
    setDragPos(null);
  };
  const onPipClick = (e: MouseEvent<HTMLButtonElement>) => {
    // A drag ends with a click on the captured element; that is not a tap. Keyboard and
    // screen-reader activation (detail 0) always swap.
    if (suppressClick.current && e.detail !== 0) {
      suppressClick.current = false;
      return;
    }
    suppressClick.current = false;
    if (!canSwap) return;
    const next = swapBigFeed(bigFeed);
    setBigFeed(next);
    trackUi(UiElement.CALL_VIDEO_SWAP, { value: next });
  };

  // ── Minimize / expand ───────────────────────────────────────────────────────────────────────────
  const canMinimize = Boolean(onMinimize) && (state === 'ringing' || state === 'connecting' || state === 'connected');
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const widget = useWidgetPlacement(rootEl, minimized, safe);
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
  const widgetSelfVisible = isVideo && selfView.widget;
  const widgetSelfTile =
    minimized && widgetSelfVisible && localVideoOn && localStream ? (
      <span
        className="pointer-events-none block shrink-0 overflow-hidden rounded-lg border border-white/30 bg-neutral-800 shadow"
        style={pipSizeForAspect(selfAspect, WIDGET_SELF_LONG_SIDE)}
        data-testid="call-widget-self"
      >
        <VideoTile
          stream={localStream}
          muted
          onAspect={onSelfAspect}
          className={`w-full h-full object-contain ${localMirrored ? '-scale-x-100' : ''}`}
          label="Your video"
        />
      </span>
    ) : null;

  const pipLabel = feeds.pip && feeds.pip.kind !== 'share' && feeds.pip.who === 'peer' ? `${peerName}'s video` : 'Your video';
  const showNameInStrip = isVideo
    ? !(feeds.main.kind === 'placeholder' && feeds.main.who === 'peer')
    : feeds.main.kind === 'share';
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
          ? // Floating widget, placed by useWidgetPlacement (above the composer / tab bar). z-[110]
            // keeps it above app dialogs and the photo lightbox (z-[100]).
            `fixed z-[110] left-0 top-0 max-w-[calc(100vw-1.5rem)] flex flex-col overflow-hidden rounded-2xl border border-white/15 bg-neutral-900/95 text-white shadow-2xl backdrop-blur-md ${
              widget.dragging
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
              } flex items-center justify-center overflow-hidden ${zoomEnabled ? 'touch-none' : ''}`
        }
        style={minimized && mainShowsMedia ? { width: widgetVideo.width, height: widgetVideo.height } : undefined}
        onClick={onStageTap}
        {...zoomHandlers}
        data-testid="call-stage"
        data-big-feed={feeds.main.kind === 'share' ? 'share' : feeds.main.who}
        data-layout={feeds.side ? 'side-by-side' : 'main'}
        data-track-exempt="duplicate: a tap on the call video shows or hides the controls; call.controls_toggle is emitted via trackUi in the handler only when a user tap toggles them, and a finished zoom gesture or double-tap reset emits call.video_zoom via trackUi."
      >
        <MainView
          view={feeds.main}
          peerName={peerName}
          state={state}
          media={media}
          selfCameraOff={selfCameraOff}
          reconnecting={reconnecting}
          connectedAt={connectedSince}
          window={mainWindow}
          windowRef={mainWindowEl}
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
        {minimized && mainShowsMedia && widgetSelfTile && (
          <span className="absolute bottom-1.5 end-1.5">{widgetSelfTile}</span>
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
            className="pointer-events-auto flex max-w-full items-center gap-3 rounded-full bg-black/75 py-1.5 ps-4 pe-1.5 text-sm text-white shadow"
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

      {/* Small window (video calls only): me by default, the peer after a swap or while sharing. */}
      {isVideo && feeds.pip && (
        <button
          type="button"
          className={`${minimized ? 'hidden ' : ''}absolute z-20 overflow-hidden rounded-xl border border-white/30 bg-neutral-800 shadow-lg touch-none select-none cursor-grab active:cursor-grabbing ${
            measured ? 'left-0 top-0' : 'top-[calc(env(safe-area-inset-top)+12px)] right-3'
          } ${
            dragPos
              ? ''
              : 'motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:transition-none'
          }`}
          style={{
            width: pipSize.width,
            height: pipSize.height,
            ...(measured ? { transform: `translate3d(${pipPos.x}px, ${pipPos.y}px, 0)` } : {}),
          }}
          aria-label={pipLabel}
          aria-describedby={canSwap ? hintId : undefined}
          data-testid="call-pip"
          data-pip-corner={pipPlacement.kind === 'corner' ? pipPlacement.corner : 'free'}
          data-pip-feed={feeds.pip.kind === 'share' ? 'share' : feeds.pip.who}
          onPointerDown={onPipPointerDown}
          onPointerMove={onPipPointerMove}
          onPointerUp={onPipPointerUp}
          onPointerCancel={onPipPointerCancel}
          onClick={onPipClick}
          data-track-exempt="continuous: dragging the small video window moves it (a pointer stream; where it settles is reported once as call.self_view_move via trackUi on release); a tap swaps the feeds and emits call.video_swap via trackUi in onClick."
        >
          <PipView view={feeds.pip} peerName={peerName} selfCameraOff={selfCameraOff} onAspect={onPipAspect} />
          {canSwap && (
            <span id={hintId} className="sr-only">
              Double-tap to swap
            </span>
          )}
        </button>
      )}

      {/* Incoming screen-share request (§11.5: the receiver must accept each share). */}
      {!minimized && screenRequest && (
        <div
          className="absolute z-40 left-1/2 -translate-x-1/2 bg-surface-card text-text rounded-xl shadow-2xl p-4 w-[calc(100%-2rem)] max-w-xs text-center"
          style={{ bottom: (controlsSize.height || 84) + 12 }}
          role="dialog"
          aria-label="Screen share request"
          data-testid="call-share-request"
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
          selfTile={mainShowsMedia ? null : widgetSelfTile}
          expandRef={expandRef}
          onToggleMute={onToggleMute}
          onToggleSelfView={onSetSelfView ? () => onSetSelfView('widget', !selfView.widget) : undefined}
          onHangup={onHangup}
          onExpand={() => onExpand?.()}
          onAcceptScreenShare={acceptShareFromWidget}
          onDeclineScreenShare={onDeclineScreenShare}
          onCancelScreenShare={onCancelScreenShare}
          onBodyPointerDown={widget.onPointerDown}
          consumeDragClick={widget.consumeDragClick}
        />
      )}

      {/* Minimize: collapse to the floating widget and keep using the app during the call. Fades
          with the video-call controls; reachable by keyboard while they are hidden. */}
      {!minimized && canMinimize && (
        <button
          ref={minimizeRef}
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
      {!minimized && (
        <div
          ref={setControlsRef}
          onFocus={onControlsFocus}
          onBlur={onControlsBlur}
          data-testid="call-controls"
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

              {/* Target-language menu (§12.5 / D12). A menu_item: the chosen language code rides as the
                  telemetry targetId — never caption text. The on-device engine decides availability. */}
              <label className="relative flex items-center" title="Caption language">
                <span className="sr-only">Caption translation language</span>
                <Languages className="pointer-events-none absolute left-2 w-5 h-5 text-white/70" aria-hidden="true" />
                <select
                  value={captions ? baseSubtag(captions.targetLang) : 'en'}
                  onChange={(e) => {
                    trackUi(UiElement.CALL_CAPTION_LANGUAGE_SELECT, { targetId: e.target.value });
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
  windowRef,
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
  windowRef: RefObject<HTMLDivElement | null>;
  zoom: ZoomState;
  onAspect: (aspect: number | null) => void;
}) {
  if (view.kind === 'share' || view.kind === 'video') {
    const sized = windowSize.width > 0 && windowSize.height > 0;
    const mirrored = view.kind === 'video' && view.mirrored;
    return (
      <div
        ref={windowRef}
        className="relative shrink-0 overflow-hidden"
        style={sized ? { width: windowSize.width, height: windowSize.height } : { width: '100%', height: '100%' }}
        data-testid="call-main-window"
        data-zoom={zoom.scale.toFixed(2)}
      >
        <div
          className="w-full h-full"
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
    <div className="flex flex-col items-center gap-4 px-6 text-center">
      <div className="w-28 h-28 rounded-full bg-white/10 flex items-center justify-center text-4xl font-semibold">
        {peerName.charAt(0).toUpperCase()}
      </div>
      <p className="text-xl font-medium break-words max-w-full">{peerName}</p>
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
    <span className="pointer-events-none flex w-full h-full items-center justify-center">
      <span className="w-14 h-14 rounded-full bg-white/10 flex items-center justify-center text-2xl font-semibold">
        {peerName.charAt(0).toUpperCase()}
      </span>
    </span>
  );
}

function ControlButton({
  onClick,
  active,
  disabled,
  label,
  trackId,
  trackValue,
  children,
}: {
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
