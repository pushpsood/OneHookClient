/**
 * GlobalCallController — the ONE, app-wide voice/video call orchestrator
 * (OneHookBackend/docs/voice-video-calls.md). It owns the single `onCallEvent(userId)` subscription
 * and the single live {@link CallSession}, so a call rings on ANY screen, not only while a particular
 * conversation is open (§10, web). Conversation-level call buttons drive it through {@link startCall}.
 *
 * It is framework-agnostic — a plain class with a snapshot + listener surface (like `CallSession`,
 * every dependency is injected) — so it is unit-testable under Node with fakes, and the React
 * `CallProvider` is a thin wrapper over it. Key differences from the old per-conversation hook:
 *   - INCOMING events are NOT filtered by an "open conversation": the modal shows for every match;
 *   - the caller/callee peer identity for an incoming call is resolved lazily via {@link resolvePeer};
 *   - it wires the §12 on-device {@link CaptionSession} onto the call's `control` channel.
 *
 * No SDP / ICE / caption text is ever logged here; captions stay in memory and never reach the
 * backend (§9.1 / D9).
 */

import type {
  Call,
  CallEndReason,
  CallEvent,
  CallMedia,
} from '../api/calls';
import {
  CallSession,
  type CallRole,
  type CallSessionHandlers,
  type CallSessionState,
  type DeviceKind,
  type ScreenShareState,
} from './call-session';
import { DEFAULT_PEER_VIDEO, DEFAULT_SELF_VIEW, type SelfViewPrefs } from './call-video-layout';
import {
  CaptionSession,
  type CaptionEnginePorts,
  type CaptionUiState,
  parseCaptionWire,
} from './call-captions';

/** A pending incoming call shown by the ring modal, with its peer already resolved for the UI. */
export interface IncomingCall {
  callId: string;
  matchId: string;
  media: CallMedia;
  callerDeviceId?: string;
  peerId: string;
  peerName: string;
}

/** What the caller supplies when starting a call from a conversation. */
export interface StartCallArgs {
  matchId: string;
  peerId: string;
  peerName: string;
  media: CallMedia;
}

/** A camera the user can switch to (§8). The label is shown in the menu only, never reported. */
export interface CameraOption {
  deviceId: string;
  label: string;
}

/** The sharer's banner after a request ended without a share: "declined" / "didn't answer". */
export type ScreenShareNotice = 'declined' | 'timeout';

/** How long the "declined" / "didn't answer" banner stays up. */
export const SCREEN_SHARE_NOTICE_MS = 6_000;

export { DEFAULT_PEER_VIDEO, DEFAULT_SELF_VIEW, type SelfViewPrefs } from './call-video-layout';

/** Immutable snapshot the UI renders. */
export interface GlobalCallSnapshot {
  active: boolean;
  state: CallSessionState;
  media: CallMedia;
  activeMatchId: string | null;
  peerName: string;
  incoming: IncomingCall | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  screenStream: MediaStream | null;
  muted: boolean;
  cameraOff: boolean;
  screenShareState: ScreenShareState;
  screenRequest: string | null;
  /** SHARER: the last request was declined / went unanswered (cleared after a few seconds). */
  screenShareNotice: ScreenShareNotice | null;
  /** The peer's device, from their `capabilities` (names it in the share banners), else null. */
  peerDevice: DeviceKind | null;
  canSendScreen: boolean;
  /** My own video on the full screen / in the widget, for this call (§6). */
  selfView: SelfViewPrefs;
  /**
   * The other person's camera video is shown (§5): one setting for the full screen and the minimized
   * windows; shown by default, kept for the rest of the call, a new call starts shown.
   */
  peerVideo: boolean;
  /** This device's cameras (§8). The menu shows only when there is more than one. */
  cameras: CameraOption[];
  /** The camera in use, when known. */
  cameraId: string | null;
  lastEndReason: CallEndReason | null;
  error: string | null;
  /** Bumps whenever a call ends, so a conversation can refresh its call-history timeline. */
  historyNonce: number;
  /** On-device caption / translation state (§12), or null when no call is live. */
  captions: CaptionUiState | null;
  /** Whether this browser can do on-device captions at all (drives the disabled toggle). */
  captionsSupported: boolean;
  /** Epoch ms when the live call first connected (drives the call-duration clock), else null. */
  connectedAt: number | null;
  /** Media was connected and the connection dropped; it is recovering ("Reconnecting…"). */
  reconnecting: boolean;
}

export interface SessionFactoryParams {
  role: CallRole;
  selfUserId: string;
  peerId: string;
  matchId: string;
  media: CallMedia;
  callId?: string;
  callerDeviceId?: string;
  handlers: CallSessionHandlers;
}

export interface GlobalCallControllerDeps {
  currentUserId: string;
  /** Subscribe to the signed-in user's call events and decline a ringing call. */
  subscribeToCallEvents(userId: string, onEvent: (event: CallEvent) => void): () => void;
  declineCall(callId: string): Promise<Call>;
  /** Build a {@link CallSession} wired to the browser's WebRTC + crypto, or null when unavailable. */
  makeSession(params: SessionFactoryParams): CallSession | null;
  /** Resolve the other participant of a match (for an INCOMING call we only have the matchId). */
  resolvePeer(matchId: string): Promise<{ peerId: string; peerName: string }>;
  /** Map a raw error to friendly copy. */
  friendlyError(error: unknown): string;
  /** On-device caption engines for this platform, or null when captions are unsupported. */
  makeCaptionPorts?(): CaptionEnginePorts | null;
  captionsSupported?: boolean;
  /** D13: the local user's "Help translate my captions" setting (enables the sender fallback). */
  getHelpTranslateCaptions?(): Promise<boolean>;
  /** Device language — detection fallback AND default caption target (D12). */
  deviceLanguage?: string;
  canSendScreen?: boolean;
  /** Clock for {@link GlobalCallSnapshot.connectedAt}; injectable for tests (defaults to Date.now). */
  now?: () => number;
  /**
   * Cold-start recovery (§8.1 "On app start, call getActiveCall"). All three are needed; without
   * them no recovery runs. `callDeviceId` is the same device id call sessions use.
   */
  getActiveCall?(): Promise<Call | null>;
  /** The device's cameras (`enumerateDevices` video inputs; labels once camera permission is granted). */
  listCameras?(): Promise<CameraOption[]>;
  /** Subscribe to camera hot-plug (`devicechange`). Returns an unsubscribe. */
  onDeviceChange?(listener: () => void): () => void;
  endCall?(callId: string, reason: CallEndReason): Promise<Call>;
  callDeviceId?(): Promise<string>;
  /**
   * Other tabs of this browser share the device id, so a call live in another tab looks "owned by
   * this device". The controller holds this lock while it has a session (returns a release), and
   * recovery skips when {@link callLiveInAnotherTab} says another tab holds it.
   */
  holdCallLock?(): () => void;
  callLiveInAnotherTab?(): Promise<boolean>;
}

type Listener = () => void;

export class GlobalCallController {
  private readonly deps: GlobalCallControllerDeps;
  private readonly listeners = new Set<Listener>();
  private unsubscribe: (() => void) | null = null;

  private session: CallSession | null = null;
  private captionSession: CaptionSession | null = null;
  /** Guards the async peer resolution for an incoming call against races. */
  private incomingToken = 0;
  /** The INCOMING call whose peer is still being resolved (not yet in the snapshot). */
  private pendingIncomingCallId: string | null = null;
  /** Cold-start recovery runs once per controller (one per signed-in user per page load). */
  private recoveryStarted = false;
  private releaseCallLock: (() => void) | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private stopDeviceWatch: (() => void) | null = null;

  private snapshot: GlobalCallSnapshot;

  constructor(deps: GlobalCallControllerDeps) {
    this.deps = deps;
    this.snapshot = {
      active: false,
      state: 'idle',
      media: 'AUDIO',
      activeMatchId: null,
      peerName: '',
      incoming: null,
      localStream: null,
      remoteStream: null,
      screenStream: null,
      muted: false,
      cameraOff: false,
      screenShareState: 'none',
      screenRequest: null,
      screenShareNotice: null,
      peerDevice: null,
      canSendScreen: Boolean(deps.canSendScreen),
      selfView: { ...DEFAULT_SELF_VIEW },
      peerVideo: DEFAULT_PEER_VIDEO,
      cameras: [],
      cameraId: null,
      lastEndReason: null,
      error: null,
      historyNonce: 0,
      captions: null,
      captionsSupported: Boolean(deps.captionsSupported),
      connectedAt: null,
      reconnecting: false,
    };
  }

  // ── Store surface ─────────────────────────────────────────────────────────────

  getSnapshot(): GlobalCallSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<GlobalCallSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  /** Begin the single global call-event subscription. Safe to call once per signed-in user. */
  start(): void {
    if (this.unsubscribe || !this.deps.currentUserId) return;
    this.unsubscribe = this.deps.subscribeToCallEvents(this.deps.currentUserId, (event) =>
      this.onCallEvent(event)
    );
    if (!this.recoveryStarted) {
      this.recoveryStarted = true;
      void this.recoverActiveCall();
    }
  }

  /**
   * After a reload or crash the server still holds this user's call until the heartbeat lease and
   * the sweeper end it, and startCall is refused as "already in a call" until then. If the live call
   * belongs to THIS device (as the caller, or as the callee that answered it here) and no session is
   * running for it, it is dead: end it now. A call owned by another of the user's devices is left
   * alone (they may be on it on their phone), and a call still ringing for this user is an incoming
   * call, so it is shown rather than ended.
   */
  private async recoverActiveCall(): Promise<void> {
    const { getActiveCall, endCall, callDeviceId } = this.deps;
    if (!getActiveCall || !endCall || !callDeviceId) return;
    try {
      const call = await getActiveCall();
      if (!call || call.status === 'ENDED' || this.session || !this.unsubscribe) return;
      const me = this.deps.currentUserId;
      if (call.status === 'RINGING' && call.calleeId === me) {
        if (this.snapshot.incoming?.callId !== call.callId && this.pendingIncomingCallId !== call.callId) {
          void this.presentIncoming({
            userId: me,
            callId: call.callId,
            matchId: call.matchId,
            kind: 'INCOMING',
            media: call.media,
            fromDeviceId: call.callerDeviceId ?? null,
            at: call.createdAt,
          });
        }
        return;
      }
      const deviceId = await callDeviceId();
      const ownedHere =
        (call.callerId === me && call.callerDeviceId === deviceId) ||
        (call.calleeId === me && call.status !== 'RINGING' && call.answeredByDeviceId === deviceId);
      if (!ownedHere || this.session || !this.unsubscribe) return;
      if (await this.deps.callLiveInAnotherTab?.()) return; // the call is running in another tab
      if (this.session || !this.unsubscribe) return;
      // The server normalizes HANGUP (a caller's ringing call becomes CANCELLED).
      await endCall(call.callId, 'HANGUP');
      this.set({ historyNonce: this.snapshot.historyNonce + 1 });
    } catch {
      /* best effort: the lease and the sweeper still end the call */
    }
  }

  /** Tear down the subscription and any live call. Call on sign-out / unmount. */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    void this.session?.hangup();
    this.session = null;
    this.releaseLock();
    this.disposeCaptions();
    this.set({ incoming: null });
  }

  // ── Event routing (GLOBAL — no open-conversation filter) ────────────────────────

  private onCallEvent(event: CallEvent): void {
    if (event.kind === 'INCOMING') {
      // A call rings regardless of which conversation (if any) is open.
      if (this.session) return; // already in / setting up a call → the backend returns BUSY
      void this.presentIncoming(event);
      return;
    }
    const session = this.session;
    if (!session) {
      // Still ringing here (no session yet): the caller cancelled, the ring timed out, or another of
      // our devices answered. Stop ringing, including a ring whose peer is still being resolved.
      if (event.kind === 'ENDED' || event.kind === 'ANSWERED_ELSEWHERE') this.dismissIncoming(event.callId);
      return;
    }
    // A session learns its callId from startCall (caller) or the INCOMING event (callee). Until then no
    // event can be for it, and an ENDED for some other call must not tear it down.
    if (session.getCallId() === event.callId) {
      void session.handleEvent(event);
    }
  }

  private dismissIncoming(callId: string): void {
    if (this.pendingIncomingCallId === callId) {
      this.incomingToken++; // drops the in-flight presentIncoming for this call
      this.pendingIncomingCallId = null;
    }
    if (this.snapshot.incoming?.callId === callId) {
      this.set({ incoming: null, historyNonce: this.snapshot.historyNonce + 1 });
    }
  }

  private async presentIncoming(event: CallEvent): Promise<void> {
    const token = ++this.incomingToken;
    this.pendingIncomingCallId = event.callId;
    let peerId = '';
    let peerName = 'Your Match';
    try {
      const resolved = await this.deps.resolvePeer(event.matchId);
      peerId = resolved.peerId;
      peerName = resolved.peerName || 'Your Match';
    } catch {
      /* fall back to a generic label; the callee flow still gets callerDeviceId from the Call */
    }
    // Drop if a newer incoming/active call superseded this one while we resolved the peer.
    if (token !== this.incomingToken || this.session) return;
    this.pendingIncomingCallId = null;
    this.set({
      incoming: {
        callId: event.callId,
        matchId: event.matchId,
        media: event.media ?? 'AUDIO',
        callerDeviceId: event.fromDeviceId ?? undefined,
        peerId,
        peerName,
      },
    });
  }

  // ── Call actions ────────────────────────────────────────────────────────────

  /** Start an outbound call from a conversation. */
  async startCall(args: StartCallArgs): Promise<void> {
    if (this.session || !args.peerId) return;
    const session = this.deps.makeSession({
      role: 'caller',
      selfUserId: this.deps.currentUserId,
      peerId: args.peerId,
      matchId: args.matchId,
      media: args.media,
      handlers: this.buildHandlers(),
    });
    if (!session) {
      this.set({ error: 'Calling is not available in this browser.' });
      return;
    }
    this.session = session;
    this.acquireLock();
    this.set({ active: true, media: args.media, activeMatchId: args.matchId, peerName: args.peerName, error: null });
    await session.start();
  }

  /** Accept the ringing incoming call (optionally answering a video call audio-only). */
  async acceptIncoming(media?: CallMedia): Promise<void> {
    const incoming = this.snapshot.incoming;
    if (!incoming || this.session || !incoming.peerId) return;
    const chosen = media ?? incoming.media;
    const session = this.deps.makeSession({
      role: 'callee',
      selfUserId: this.deps.currentUserId,
      peerId: incoming.peerId,
      matchId: incoming.matchId,
      media: chosen,
      callId: incoming.callId,
      callerDeviceId: incoming.callerDeviceId,
      handlers: this.buildHandlers(),
    });
    if (!session) {
      this.set({ error: 'Calling is not available in this browser.' });
      return;
    }
    this.session = session;
    this.acquireLock();
    this.set({
      active: true,
      media: chosen,
      activeMatchId: incoming.matchId,
      peerName: incoming.peerName,
      incoming: null,
      error: null,
    });
    await session.accept(chosen);
  }

  /** Decline the ringing incoming call. */
  async declineIncoming(): Promise<void> {
    const incoming = this.snapshot.incoming;
    this.set({ incoming: null });
    if (!incoming) return;
    try {
      await this.deps.declineCall(incoming.callId);
    } catch (error) {
      this.set({ error: this.deps.friendlyError(error) });
    } finally {
      this.set({ historyNonce: this.snapshot.historyNonce + 1 });
    }
  }

  async hangup(): Promise<void> {
    await this.session?.hangup();
  }

  toggleMute(): void {
    this.session?.toggleMute();
  }
  toggleCamera(): void {
    this.session?.toggleCamera();
  }

  /**
   * Share my screen. NOT async on purpose: it must reach `getDisplayMedia` inside the user's click,
   * so nothing here may await before the session opens the screen picker.
   */
  startScreenShare(): Promise<void> {
    const session = this.session;
    if (!session) return Promise.resolve();
    const started = session.startScreenShare();
    this.clearNotice();
    return started.catch((error: unknown) => {
      this.set({ error: this.deps.friendlyError(error) });
    });
  }
  stopScreenShare(): void {
    this.session?.stopScreenShare();
  }
  /** The waiting banner's Cancel: withdraw the request the peer has not answered. */
  cancelScreenShare(): void {
    this.session?.cancelScreenShareRequest();
  }
  acceptScreenShare(): void {
    const id = this.snapshot.screenRequest;
    if (id) {
      this.session?.acceptScreenShare(id);
      this.set({ screenRequest: null });
    }
  }
  declineScreenShare(): void {
    const id = this.snapshot.screenRequest;
    if (id) {
      this.session?.declineScreenShare(id);
      this.set({ screenRequest: null });
    }
  }

  /** Show / hide my own video on the full screen or in the widget, for the rest of this call (§6). */
  setSelfView(surface: keyof SelfViewPrefs, visible: boolean): void {
    if (this.snapshot.selfView[surface] === visible) return;
    this.set({ selfView: { ...this.snapshot.selfView, [surface]: visible } });
  }

  /**
   * Show / hide the other person's camera video for the rest of this call (§5). One setting for the
   * full screen and the minimized windows. View only: the received tracks and audio are untouched.
   */
  setPeerVideo(visible: boolean): void {
    if (this.snapshot.peerVideo === visible) return;
    this.set({ peerVideo: visible });
  }

  /** Switch to another camera (§8); the choice holds for the rest of the call. */
  async selectCamera(deviceId: string): Promise<void> {
    const session = this.session;
    if (!session || deviceId === this.snapshot.cameraId) return;
    try {
      await session.selectCamera(deviceId);
      if (this.session === session) this.set({ cameraId: deviceId });
    } catch (error) {
      this.set({ error: this.deps.friendlyError(error) });
    }
  }

  /** Re-read the cameras (labels appear once permission is granted; devices can be plugged in). */
  async refreshCameras(): Promise<void> {
    if (!this.deps.listCameras || !this.session) return;
    try {
      const cameras = await this.deps.listCameras();
      if (this.session) this.set({ cameras });
    } catch {
      /* best effort: the menu just does not show */
    }
  }

  clearError(): void {
    this.set({ error: null });
  }
  clearEnded(): void {
    this.set({ lastEndReason: null });
  }

  // ── Captions (§12) ────────────────────────────────────────────────────────────

  async enableCaptions(): Promise<void> {
    await this.captionSession?.enableLocalCaptions();
  }
  disableCaptions(): void {
    this.captionSession?.disableLocalCaptions();
  }
  async setCaptionLanguage(lang: string): Promise<void> {
    await this.captionSession?.setTargetLanguage(lang);
  }

  private async initCaptions(): Promise<void> {
    if (this.captionSession || !this.deps.makeCaptionPorts || !this.deps.captionsSupported) return;
    const ports = this.deps.makeCaptionPorts();
    if (!ports) return;
    const helpTranslateCaptions = (await this.deps.getHelpTranslateCaptions?.()) ?? false;
    const session = this.session;
    if (!session) return;
    this.captionSession = new CaptionSession({
      ports,
      send: (message) => session.sendCaptionControlMessage(message),
      onChange: (state) => this.set({ captions: state }),
      deviceLanguage: this.deps.deviceLanguage ?? 'en-US',
      helpTranslateCaptions,
    });
    await this.captionSession.refreshAvailability();
  }

  private disposeCaptions(): void {
    this.captionSession?.dispose();
    this.captionSession = null;
  }

  // ── Session handlers → snapshot ──────────────────────────────────────────────

  private buildHandlers(): CallSessionHandlers {
    return {
      onStateChange: (state) =>
        this.set(
          state === 'connected' && this.snapshot.connectedAt === null
            ? { state, connectedAt: (this.deps.now ?? Date.now)() }
            : { state }
        ),
      onLocalStream: (localStream) => this.onLocalStream(localStream),
      onRemoteStream: (remoteStream) => this.set({ remoteStream }),
      onScreenStream: (screenStream) => this.set({ screenStream }),
      onScreenShareRequest: (screenRequest) => this.set({ screenRequest }),
      onScreenShareOutcome: (outcome) => {
        if (outcome === 'declined' || outcome === 'timeout') this.showNotice(outcome);
        else this.clearNotice();
      },
      onPeerDevice: (peerDevice) => this.set({ peerDevice }),
      onScreenShareRequestExpired: (shareId) => {
        if (this.snapshot.screenRequest === shareId) this.set({ screenRequest: null });
      },
      onScreenShareStateChange: (screenShareState) => this.set({ screenShareState }),
      onMuteChange: (muted) => this.set({ muted }),
      onCameraChange: (cameraOff) => this.set({ cameraOff }),
      onReconnectingChange: (reconnecting) => this.set({ reconnecting }),
      onControlChannelOpen: () => void this.initCaptions(),
      onCaptionControlMessage: (raw) => {
        const parsed = parseCaptionWire(raw);
        if (parsed) void this.captionSession?.handleWire(parsed);
      },
      onError: (error) => this.set({ error: this.deps.friendlyError(error) }),
      onEnded: (reason) => this.onCallEnded(reason),
    };
  }

  private onLocalStream(localStream: MediaStream): void {
    const cameraId = localStream.getVideoTracks?.()[0]?.getSettings?.().deviceId ?? this.snapshot.cameraId;
    this.set({ localStream, cameraId: cameraId ?? null });
    // Camera labels are readable once the camera is open, so list them now.
    void this.refreshCameras();
    if (!this.stopDeviceWatch && this.deps.onDeviceChange) {
      this.stopDeviceWatch = this.deps.onDeviceChange(() => void this.refreshCameras());
    }
  }

  private showNotice(screenShareNotice: ScreenShareNotice): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.set({ screenShareNotice });
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = null;
      this.set({ screenShareNotice: null });
    }, SCREEN_SHARE_NOTICE_MS);
  }

  private clearNotice(): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    if (this.snapshot.screenShareNotice) this.set({ screenShareNotice: null });
  }

  private acquireLock(): void {
    this.releaseLock();
    this.releaseCallLock = this.deps.holdCallLock?.() ?? null;
  }

  private releaseLock(): void {
    this.releaseCallLock?.();
    this.releaseCallLock = null;
  }

  private onCallEnded(reason: CallEndReason | null): void {
    this.disposeCaptions();
    this.session = null;
    this.releaseLock();
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.stopDeviceWatch?.();
    this.stopDeviceWatch = null;
    this.set({
      lastEndReason: reason,
      active: false,
      state: 'idle',
      activeMatchId: null,
      localStream: null,
      remoteStream: null,
      screenStream: null,
      muted: false,
      cameraOff: false,
      screenShareState: 'none',
      screenRequest: null,
      screenShareNotice: null,
      peerDevice: null,
      // The next call starts from the defaults (§6, §5) with its own camera.
      selfView: { ...DEFAULT_SELF_VIEW },
      peerVideo: DEFAULT_PEER_VIDEO,
      cameras: [],
      cameraId: null,
      captions: null,
      connectedAt: null,
      reconnecting: false,
      historyNonce: this.snapshot.historyNonce + 1,
    });
  }
}
