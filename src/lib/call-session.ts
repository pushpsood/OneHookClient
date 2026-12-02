/**
 * CallSession — the 1:1 voice/video call state machine that wraps an `RTCPeerConnection` and
 * implements the caller / callee flows of OneHookBackend/docs/voice-video-calls.md §8.1.
 *
 * Responsibilities:
 *   - relay-only ICE (`iceTransportPolicy: "relay"`, plus a second guard that drops any non-relay
 *     candidate before it is sealed or added — §9.2), so neither peer learns the other's IP;
 *   - audio (and camera video) tracks, a PRE-NEGOTIATED `screen` video transceiver and a negotiated
 *     `control` data channel (id 0) built up front, so screen share needs no renegotiation (§6.1);
 *   - ICE batched ~250 ms and relayed, sealed, to the SINGLE peer device handling the call;
 *   - ignoring SIGNAL events not addressed to this device, ANSWERED_ELSEWHERE, the 45 s caller ring
 *     timeout (→ endCall MISSED), a 30 s heartbeat once connected, a 4 min ICE-server refresh + ICE
 *     restart, mute / camera toggles, and the §11 screen-share request/accept handshake over `control`;
 *   - full teardown on ENDED and cold-start recovery via getActiveCall.
 *
 * Every SDP / ICE payload is sealed with the chat E2EE envelope (wire v2 + the `0x02` call frame) by
 * the injected `crypto` port — this session never touches key material and never logs SDP, ICE or
 * ciphertext. All WebRTC and transport dependencies are INJECTED so the whole machine is unit-testable
 * with a fake `RTCPeerConnection` and a fake API.
 */

import {
  computeSas,
  extractDtlsFingerprint,
  filterRelayCandidates,
  frameCallSignal,
  isRelayCandidate,
  lastVideoMid,
  parseCallSignal,
  type CallIceCandidate,
} from './call-signal';
import { isCaptionWireType, type TranslatePair } from './call-captions';
import type { Call, CallEndReason, CallEvent, CallMedia, IceServerConfig } from '../api/calls';

export const RING_TIMEOUT_MS = 45_000;
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const ICE_REFRESH_INTERVAL_MS = 4 * 60_000;
/**
 * TURN credentials last 300 s. Before answering a restart offer, credentials older than this are
 * fetched again, so the new relay candidates are not gathered with expired ones.
 */
export const ICE_CREDENTIAL_MAX_AGE_MS = 4 * 60_000;
/** How long the opening `capabilities` message waits for the on-device translate-pair probe. */
export const CAPABILITIES_PROBE_TIMEOUT_MS = 1_500;
export const ICE_BATCH_MS = 250;
export const SCREEN_ACCEPT_TIMEOUT_MS = 15_000;
/** The receiver drops an unanswered share prompt this much before the sharer gives up on it. */
export const SCREEN_REQUEST_EXPIRY_MARGIN_MS = 1_000;

/** The call lifecycle as the UI sees it. Distinct from the server `CallStatus`. */
export type CallSessionState =
  | 'idle'
  | 'ringing' // caller: waiting for an answer. callee: ringing for the user to accept.
  | 'connecting' // answered; media is being established.
  | 'connected' // media is up.
  | 'ended';

export type CallRole = 'caller' | 'callee';

/** Who/what is currently on the pre-negotiated screen transceiver. */
export type ScreenShareState = 'none' | 'requesting' | 'sending' | 'receiving';

/** The injected API surface — exactly the subset of `CallApi` this session calls. */
export interface CallSessionApi {
  getIceServers(matchId: string, deviceId: string): Promise<IceServerConfig | null>;
  startCall(
    matchId: string,
    media: CallMedia,
    fromDeviceId: string,
    offerCiphertext: string
  ): Promise<Call>;
  acceptCall(callId: string, deviceId: string, answerCiphertext: string): Promise<Call>;
  declineCall(callId: string): Promise<Call>;
  endCall(callId: string, reason: CallEndReason): Promise<Call>;
  heartbeatCall(callId: string): Promise<Call>;
  relayCallSignal(params: {
    matchId: string;
    callId: string;
    toUserId: string;
    toDeviceId: string;
    fromDeviceId: string;
    ciphertext: string;
  }): Promise<void>;
  getCall(callId: string): Promise<Call | null>;
  getActiveCall(): Promise<Call | null>;
}

/** The injected crypto port — the three call-signal methods added to `ChatEncryptionManager`. */
export interface CallSessionCrypto {
  callDeviceId(): Promise<string>;
  sealCallSignalToPeer(peerId: string, matchId: string, plaintext: string): Promise<string>;
  sealCallSignalToDevice(
    peerId: string,
    matchId: string,
    deviceId: string,
    plaintext: string
  ): Promise<string>;
  openCallSignal(matchId: string, ciphertext: string): Promise<string>;
}

/** Everything the session needs from the outside world, all injectable for tests. */
export interface CallSessionDeps {
  api: CallSessionApi;
  crypto: CallSessionCrypto;
  createPeerConnection(config: RTCConfiguration): RTCPeerConnection;
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  /** Optional: absent on mobile web, which can only RECEIVE a screen share. */
  getDisplayMedia?: (constraints?: DisplayMediaStreamOptions) => Promise<MediaStream>;
  /**
   * Optional: subscribe to network changes (e.g. the window `online` event). Returns an unsubscribe.
   * On a change the session fetches fresh ICE servers, and the caller also restarts ICE (§8.1).
   */
  onNetworkChange?: (listener: () => void) => () => void;
  /**
   * Optional: the language pairs this device can translate on device, advertised in the opening
   * `capabilities` message (§12.3 `translatePairs`). Absent or failing means an empty list.
   */
  getTranslatePairs?: () => Promise<TranslatePair[]>;
  /** Clock for the ICE-credential age; injectable for tests (defaults to Date.now). */
  now?: () => number;
}

/** UI callbacks. All optional; the session never assumes a handler is present. */
export interface CallSessionHandlers {
  onStateChange?(state: CallSessionState): void;
  onLocalStream?(stream: MediaStream): void;
  onRemoteStream?(stream: MediaStream): void;
  onScreenStream?(stream: MediaStream | null): void;
  onSasChange?(emojis: string[] | null): void;
  /** The peer asked to share their screen; the UI must accept or decline (§11.5). */
  onScreenShareRequest?(shareId: string): void;
  /**
   * The peer's request went unanswered for as long as the sharer waits for it, so the sharer has
   * already given up: the UI must drop the prompt (a late accept would show a share that never starts).
   */
  onScreenShareRequestExpired?(shareId: string): void;
  onScreenShareStateChange?(state: ScreenShareState): void;
  onMuteChange?(muted: boolean): void;
  onCameraChange?(cameraOff: boolean): void;
  /**
   * Media was connected and the peer connection is now `disconnected` (or `failed` and recovering):
   * the UI shows "Reconnecting…". Called with false once it is `connected` again.
   */
  onReconnectingChange?(reconnecting: boolean): void;
  /**
   * The `control` channel opened — the caption layer (§12) can now start sending/receiving caption
   * messages through {@link CallSession.sendCaptionControlMessage}.
   */
  onControlChannelOpen?(): void;
  /**
   * A caption-family `control` message arrived (`caption`, `caption.state`, `translate.request`,
   * `translate.response`, `capabilities`). The raw JSON object is forwarded verbatim; the caption
   * layer parses it with `parseCaptionWire`. CallSession never inspects caption TEXT (§12.4 / D9).
   */
  onCaptionControlMessage?(message: unknown): void;
  onEnded?(reason: CallEndReason | null): void;
  onError?(error: Error): void;
}

export interface CallSessionParams {
  role: CallRole;
  selfUserId: string;
  peerId: string;
  matchId: string;
  media: CallMedia;
  /** Known up front for the callee (from the INCOMING event / getCall); assigned on start for the caller. */
  callId?: string;
  /** The caller's device id, for the callee to seal its answer to (from the Call record). */
  callerDeviceId?: string;
  handlers?: CallSessionHandlers;
}

/** The control-channel message envelope (§11.3 / §12.3). Unknown types are ignored. */
interface ControlMessage {
  type: string;
  v?: number;
  shareId?: string;
  canSendScreen?: boolean;
  canReceiveScreen?: boolean;
  translatePairs?: TranslatePair[];
}

const CONTROL_VERSION = 1;

export class CallSession {
  private readonly deps: CallSessionDeps;
  private readonly handlers: CallSessionHandlers;
  readonly role: CallRole;
  readonly selfUserId: string;
  readonly peerId: string;
  readonly matchId: string;
  private media: CallMedia;

  private state: CallSessionState = 'idle';
  private callId: string | null = null;
  private selfDeviceId: string | null = null;
  /** The single peer device this call is bound to (caller's device for the callee, and vice versa). */
  private peerDeviceId: string | null = null;

  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  /** Rebuilt (new object) whenever a remote track arrives, so the UI re-binds its media elements. */
  private remoteStream = new MediaStream();
  private screenTransceiver: RTCRtpTransceiver | null = null;
  /** The peer's `screen` m-section (the last video m-line of the offer), for the callee side. */
  private screenMid: string | null = null;
  private cameraTransceiver: RTCRtpTransceiver | null = null;
  private controlChannel: RTCDataChannel | null = null;

  /** OUR screen capture while we share (stopped on stop / teardown). */
  private displayStream: MediaStream | null = null;
  /**
   * The PEER's screen, as received on the pre-negotiated screen transceiver. Its track arrives once,
   * at negotiation, and is reused for every share in the call, so it is re-shown on each accept.
   */
  private remoteScreenStream: MediaStream | null = null;
  private screenRequestTimer: ReturnType<typeof setTimeout> | null = null;
  private screenShareState: ScreenShareState = 'none';
  private pendingShareId: string | null = null;
  private screenAcceptTimer: ReturnType<typeof setTimeout> | null = null;

  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private iceRefreshTimer: ReturnType<typeof setInterval> | null = null;
  /** When the ICE servers (TURN credentials) in use were fetched, for the restart-offer age check. */
  private iceConfigFetchedAt: number | null = null;
  private stopNetworkWatch: (() => void) | null = null;
  private iceRestartInFlight = false;
  private reconnecting = false;
  private iceBatchTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingCandidates: CallIceCandidate[] = [];
  /**
   * Local candidates are trickled only once BOTH sides are listening for them: the callee after its
   * acceptCall succeeded, the caller after it applied the answer. Earlier ones are buffered (or already
   * ride in the offer/answer SDP), never dropped.
   */
  private trickleReady = false;
  /** Remote candidates that arrived before the remote description was applied; added right after it. */
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private remoteDescriptionApplied = false;
  /** Serializes subscription events, so an ICE batch is never applied mid-way through the answer. */
  private eventQueue: Promise<void> = Promise.resolve();

  private muted = false;
  private cameraOff = false;
  private localFingerprint: string | null = null;
  private remoteFingerprint: string | null = null;
  private sas: string[] | null = null;
  private endReason: CallEndReason | null = null;

  constructor(deps: CallSessionDeps, params: CallSessionParams) {
    this.deps = deps;
    this.handlers = params.handlers ?? {};
    this.role = params.role;
    this.selfUserId = params.selfUserId;
    this.peerId = params.peerId;
    this.matchId = params.matchId;
    this.media = params.media;
    this.callId = params.callId ?? null;
    this.peerDeviceId = params.callerDeviceId ?? null; // set for the callee from the Call record
  }

  // ── Public surface ──────────────────────────────────────────────────────────

  getState(): CallSessionState {
    return this.state;
  }

  getCallId(): string | null {
    return this.callId;
  }

  getSas(): string[] | null {
    return this.sas;
  }

  getRemoteStream(): MediaStream {
    return this.remoteStream;
  }

  isMuted(): boolean {
    return this.muted;
  }

  isCameraOff(): boolean {
    return this.cameraOff;
  }

  canSendScreen(): boolean {
    return typeof this.deps.getDisplayMedia === 'function';
  }

  getScreenShareState(): ScreenShareState {
    return this.screenShareState;
  }

  /** CALLER: build the offer and start the call. Resolves once startCall returns (RINGING or BUSY). */
  async start(): Promise<void> {
    try {
      this.selfDeviceId = await this.deps.crypto.callDeviceId();
      const icePromise = this.deps.api.getIceServers(this.matchId, this.selfDeviceId);
      const iceConfig = await icePromise;
      if (iceConfig) this.iceConfigFetchedAt = this.now();
      await this.buildPeerConnection(iceConfig);

      const offer = await this.pc!.createOffer();
      await this.pc!.setLocalDescription(offer);
      await this.waitForIceGathering();

      const sdp = this.pc!.localDescription?.sdp ?? offer.sdp ?? '';
      // Candidates gathered so far are inside the offer SDP; only later ones still need trickling.
      this.pendingCandidates = [];
      this.localFingerprint = extractDtlsFingerprint(sdp);
      const offerCiphertext = await this.deps.crypto.sealCallSignalToPeer(
        this.peerId,
        this.matchId,
        frameCallSignal({ t: 'offer', callId: this.callId ?? 'pending', sdp, fingerprint: this.localFingerprint ?? undefined })
      );

      // Hung up while the offer was being built: never place (and ring) a call nobody is waiting for.
      if (this.hasEnded()) return;
      const call = await this.deps.api.startCall(
        this.matchId,
        this.media,
        this.selfDeviceId,
        offerCiphertext
      );
      this.callId = call.callId;

      if (this.hasEnded()) {
        // The user hung up while startCall was in flight: without this the callee keeps ringing
        // until the sweeper ends the call a minute later.
        if (call.status !== 'ENDED') void this.deps.api.endCall(call.callId, 'CANCELLED').catch(() => undefined);
        return;
      }
      if (call.status === 'ENDED') {
        // The only ENDED startCall result is BUSY (§6.2).
        this.finish(call.endReason ?? 'BUSY');
        return;
      }
      this.setState('ringing');
      this.ringTimer = setTimeout(() => void this.onRingTimeout(), RING_TIMEOUT_MS);
    } catch (error) {
      this.fail(error);
    }
  }

  /** CALLEE: accept an incoming call. `media` lets the callee answer a VIDEO call audio-only. */
  async accept(media?: CallMedia): Promise<void> {
    try {
      if (!this.callId) throw new Error('Cannot accept a call without a callId.');
      if (media) this.media = media;
      this.selfDeviceId = await this.deps.crypto.callDeviceId();

      // Fetch the sealed offer and the caller's device, then ICE servers in parallel.
      const call = await this.deps.api.getCall(this.callId);
      if (!call || call.status === 'ENDED') {
        this.finish(call?.endReason ?? 'CANCELLED');
        return;
      }
      this.peerDeviceId = call.callerDeviceId ?? this.peerDeviceId;
      if (!call.offerCiphertext) throw new Error('The incoming call has no offer to answer.');

      const iceConfig = await this.deps.api.getIceServers(this.matchId, this.selfDeviceId);
      if (iceConfig) this.iceConfigFetchedAt = this.now();

      // The offer is bound to this call by getCall, not by its callId: a caller seals it before
      // startCall assigns the id (Android omits it, iOS sends "", web "pending").
      const offerPlaintext = await this.deps.crypto.openCallSignal(this.matchId, call.offerCiphertext);
      const offerSignal = parseCallSignal(offerPlaintext);
      if (!offerSignal?.sdp || offerSignal.t !== 'offer') {
        throw new Error('The incoming call offer could not be read.');
      }

      // Applies the offer, then puts our tracks on the transceivers the offer created.
      await this.buildPeerConnection(iceConfig, offerSignal.sdp);
      this.remoteFingerprint = extractDtlsFingerprint(offerSignal.sdp) ?? offerSignal.fingerprint ?? null;

      const answer = await this.pc!.createAnswer();
      await this.pc!.setLocalDescription(answer);
      await this.waitForIceGathering();

      const answerSdp = this.pc!.localDescription?.sdp ?? answer.sdp ?? '';
      // Candidates gathered so far are inside the answer SDP.
      this.pendingCandidates = [];
      this.localFingerprint = extractDtlsFingerprint(answerSdp);
      await this.updateSas();

      if (!this.peerDeviceId) throw new Error('The caller device is unknown; cannot answer.');
      const answerCiphertext = await this.deps.crypto.sealCallSignalToDevice(
        this.peerId,
        this.matchId,
        this.peerDeviceId,
        frameCallSignal({ t: 'answer', callId: this.callId, sdp: answerSdp, fingerprint: this.localFingerprint ?? undefined })
      );

      if (this.hasEnded()) return; // hung up while the answer was being built
      await this.deps.api.acceptCall(this.callId, this.selfDeviceId, answerCiphertext);
      if (this.hasEnded()) return;
      this.setState('connecting');
      // Only now is the caller known to be listening for our candidates (it gets ACCEPTED first).
      this.trickleReady = true;
      await this.flushCandidates();
    } catch (error) {
      this.fail(error);
    }
  }

  /** CALLEE: decline a ringing call. */
  async decline(): Promise<void> {
    try {
      if (this.callId) await this.deps.api.declineCall(this.callId);
    } catch (error) {
      this.reportError(error);
    } finally {
      this.finish('DECLINED');
    }
  }

  /** Either side: hang up. The server normalizes the reason by role and state. */
  async hangup(): Promise<void> {
    const wasConnected = this.state === 'connected';
    try {
      if (this.callId) {
        await this.deps.api.endCall(this.callId, wasConnected ? 'HANGUP' : 'CANCELLED');
      }
    } catch (error) {
      this.reportError(error);
    } finally {
      this.finish(wasConnected ? 'HANGUP' : 'CANCELLED');
    }
  }

  /**
   * Route a subscription CallEvent into the session. Events for other calls are ignored. Events are
   * applied one at a time, in arrival order: an ICE batch that arrives while the answer is still being
   * decrypted must wait for it rather than race it.
   */
  handleEvent(event: CallEvent): Promise<void> {
    const run = this.eventQueue.then(() => this.processEvent(event));
    this.eventQueue = run.catch(() => undefined);
    return run;
  }

  private async processEvent(event: CallEvent): Promise<void> {
    if (this.state === 'ended') return;
    if (this.callId && event.callId !== this.callId) return;

    switch (event.kind) {
      case 'ACCEPTED':
        await this.onAccepted(event);
        break;
      case 'ANSWERED_ELSEWHERE':
        // Another of the callee's devices answered. The accepting device sent it, so it ignores it.
        if (event.fromDeviceId && event.fromDeviceId !== this.selfDeviceId) {
          this.finish('ANSWERED_ELSEWHERE');
        }
        break;
      case 'CONNECTED':
        this.setState('connected');
        this.startHeartbeat();
        break;
      case 'SIGNAL':
        await this.onSignal(event);
        break;
      case 'ENDED':
        this.finish(event.endReason ?? null);
        break;
      default:
        break; // INCOMING is handled by the ring layer, not an active session.
    }
  }

  /** Mute / unmute the microphone. Returns the new muted state. */
  toggleMute(): boolean {
    this.muted = !this.muted;
    for (const track of this.localStream?.getAudioTracks() ?? []) track.enabled = !this.muted;
    this.handlers.onMuteChange?.(this.muted);
    return this.muted;
  }

  /** Turn the camera on / off. Returns the new cameraOff state. */
  toggleCamera(): boolean {
    this.cameraOff = !this.cameraOff;
    for (const track of this.localStream?.getVideoTracks() ?? []) track.enabled = !this.cameraOff;
    this.handlers.onCameraChange?.(this.cameraOff);
    return this.cameraOff;
  }

  // ── Screen share (§11) ────────────────────────────────────────────────────────

  /** SHARER: request to share. The receiver must accept before any capture starts (§11.5). */
  async startScreenShare(): Promise<void> {
    if (!this.canSendScreen()) throw new Error('Screen sharing is not available on this device.');
    if (this.screenShareState !== 'none') return;
    const shareId = this.randomId();
    this.pendingShareId = shareId;
    this.setScreenShareState('requesting');
    this.sendControl({ type: 'screen.request', shareId });
    this.screenAcceptTimer = setTimeout(() => {
      if (this.screenShareState === 'requesting') {
        this.pendingShareId = null;
        this.setScreenShareState('none');
        this.reportError(new Error('Your match did not respond to the screen-share request.'));
      }
    }, SCREEN_ACCEPT_TIMEOUT_MS);
  }

  /** SHARER or RECEIVER: stop the active share from this side. */
  stopScreenShare(): void {
    if (this.screenShareState === 'sending') {
      this.replaceScreenTrack(null);
      for (const track of this.displayStream?.getTracks() ?? []) track.stop();
      this.displayStream = null;
      this.sendControl({ type: 'screen.stopped' });
    } else if (this.screenShareState === 'receiving') {
      // Ask the sender to stop; they own the capture (§11.5 "Stop viewing").
      this.sendControl({ type: 'screen.stop-request' });
    }
    this.setScreenShareState('none');
  }

  /** RECEIVER: accept an incoming screen-share request. */
  acceptScreenShare(shareId: string): void {
    this.clearScreenRequestTimer();
    this.sendControl({ type: 'screen.accept', shareId });
    // A 'screen.stopped' from an earlier share cleared the UI's stream; the track is the same one.
    if (this.remoteScreenStream) this.handlers.onScreenStream?.(this.remoteScreenStream);
    this.setScreenShareState('receiving');
  }

  /** RECEIVER: decline an incoming screen-share request (§11.5). */
  declineScreenShare(shareId: string): void {
    this.clearScreenRequestTimer();
    this.sendControl({ type: 'screen.decline', shareId });
  }

  // ── Caller: ACCEPTED / SIGNAL handling ──────────────────────────────────────

  private async onAccepted(event: CallEvent): Promise<void> {
    if (this.role !== 'caller' || !this.pc) return;
    this.clearRingTimer();
    this.peerDeviceId = event.fromDeviceId ?? this.peerDeviceId;
    if (!event.ciphertext) {
      this.fail(new Error('The answer was missing from the accept event.'));
      return;
    }
    try {
      const answerPlaintext = await this.deps.crypto.openCallSignal(this.matchId, event.ciphertext);
      const answerSignal = parseCallSignal(answerPlaintext, this.callId ?? undefined);
      if (!answerSignal?.sdp) throw new Error('The answer could not be read.');
      await this.pc.setRemoteDescription({ type: 'answer', sdp: answerSignal.sdp });
      await this.onRemoteDescriptionApplied();
      this.remoteFingerprint =
        extractDtlsFingerprint(answerSignal.sdp) ?? answerSignal.fingerprint ?? null;
      await this.updateSas();
      this.setState('connecting');
      this.trickleReady = true;
      await this.flushCandidates();
    } catch (error) {
      this.fail(error);
    }
  }

  private async onSignal(event: CallEvent): Promise<void> {
    // Ignore signals addressed to another of our devices (§8.1).
    if (!this.pc || !event.ciphertext) return;
    if (event.toDeviceId && event.toDeviceId !== this.selfDeviceId) return;
    try {
      const plaintext = await this.deps.crypto.openCallSignal(this.matchId, event.ciphertext);
      const signal = parseCallSignal(plaintext, this.callId ?? undefined);
      if (!signal) return;

      if (signal.t === 'ice' && signal.candidates) {
        for (const candidate of filterRelayCandidates(signal.candidates)) {
          // A peer may trickle before we have applied its description (the callee can send ICE before
          // our ACCEPTED event arrives). Adding a candidate then throws, and losing it means the two
          // TURN relays never permit each other, so queue it instead.
          if (!this.remoteDescriptionApplied) {
            this.pendingRemoteCandidates.push(candidate as RTCIceCandidateInit);
          } else {
            await this.addRemoteCandidate(candidate as RTCIceCandidateInit);
          }
        }
      } else if (signal.t === 'restart-offer' && signal.sdp) {
        // The answer gathers new relay candidates: make sure they use live TURN credentials (300 s TTL).
        if (this.iceConfigFetchedAt === null || this.now() - this.iceConfigFetchedAt >= ICE_CREDENTIAL_MAX_AGE_MS) {
          await this.refreshIceServers().catch(() => false); // stale credentials beat no answer
        }
        if (!this.pc) return;
        await this.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        await this.sendSignalToPeerDevice({ t: 'restart-answer', sdp: answer.sdp ?? '' });
      } else if (signal.t === 'restart-answer' && signal.sdp) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      }
    } catch (error) {
      this.reportError(error);
    }
  }

  // ── Peer connection construction ────────────────────────────────────────────

  /**
   * Builds the peer connection. The CALLER creates every m-section itself, in the fixed order audio,
   * [camera video], screen video, then the `control` data channel (§6.1).
   *
   * The CALLEE passes the remote offer: it applies the offer FIRST and then puts its camera on the
   * offer's camera transceiver. Transceivers made with addTransceiver() before setRemoteDescription are
   * never matched to the offer's m-sections (JSEP §5.10), so the old order sent the callee's camera on
   * a transceiver that never made it into the answer: the caller saw a black screen and only its own
   * picture-in-picture.
   */
  private async buildPeerConnection(iceConfig: IceServerConfig | null, remoteOfferSdp?: string): Promise<void> {
    if (this.hasEnded()) throw new Error('The call ended before it was set up.');
    const pc = this.deps.createPeerConnection(this.rtcConfig(iceConfig));
    this.pc = pc;

    pc.onicecandidate = (e) => this.onLocalCandidate(e.candidate);
    pc.ontrack = (e) => this.onRemoteTrack(e);
    pc.onconnectionstatechange = () => this.onConnectionStateChange();

    const localStream = await this.deps.getUserMedia({
      audio: true,
      video: this.media === 'VIDEO',
    });
    if (this.hasEnded()) {
      // Hung up while the camera / microphone prompt was open. finish() ran before these tracks
      // existed, so release them here or the camera and mic stay on with nothing left to stop them.
      for (const track of localStream.getTracks()) track.stop();
      try {
        pc.close();
      } catch {
        /* already closed by finish() */
      }
      throw new Error('The call ended before it was set up.');
    }
    this.localStream = localStream;
    // Mute / camera-off pressed before the devices started must hold for the tracks that just arrived.
    for (const track of localStream.getAudioTracks()) track.enabled = !this.muted;
    for (const track of localStream.getVideoTracks()) track.enabled = !this.cameraOff;
    // Hand the camera to the UI as soon as it starts, so the self view shows while ringing /
    // connecting instead of only after the offer or answer has been built.
    this.handlers.onLocalStream?.(this.localStream);
    // addTrack (not addTransceiver) so the callee's audio binds to the offer's audio m-section.
    for (const track of this.localStream.getAudioTracks()) pc.addTrack(track, this.localStream);
    const videoTrack = this.media === 'VIDEO' ? this.localStream.getVideoTracks()[0] : undefined;

    if (remoteOfferSdp === undefined) {
      if (videoTrack) {
        this.cameraTransceiver = pc.addTransceiver(videoTrack, {
          direction: 'sendrecv',
          streams: [this.localStream],
        });
      }
      // Pre-negotiated screen transceiver: a later share is a replaceTrack(), never a renegotiation.
      this.screenTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });
      this.createControlChannel(pc);
    } else {
      this.createControlChannel(pc);
      this.screenMid = lastVideoMid(remoteOfferSdp);
      await pc.setRemoteDescription({ type: 'offer', sdp: remoteOfferSdp });
      await this.onRemoteDescriptionApplied();
      await this.bindAnswerTransceivers(videoTrack);
    }

    this.handlers.onRemoteStream?.(this.remoteStream);
    this.startIceRefresh();
  }

  /** Negotiated control channel (id 0): screen-share handshake + the captions hook (§12). */
  private createControlChannel(pc: RTCPeerConnection): void {
    this.controlChannel = pc.createDataChannel('control', { negotiated: true, id: 0, ordered: true });
    this.wireControlChannel(this.controlChannel);
  }

  /** CALLEE: attach the camera to the offer's camera m-section and adopt its screen m-section. */
  private async bindAnswerTransceivers(videoTrack: MediaStreamTrack | undefined): Promise<void> {
    const transceivers = this.pc?.getTransceivers?.() ?? [];
    const video = transceivers.filter((t) => t.receiver?.track?.kind === 'video');
    const screen =
      video.find((t) => this.screenMid !== null && t.mid === this.screenMid) ?? video[video.length - 1] ?? null;
    const camera = video.find((t) => t !== screen) ?? null;

    if (screen) {
      screen.direction = 'sendrecv';
      this.screenTransceiver = screen;
    }
    if (camera) {
      this.cameraTransceiver = camera;
      if (videoTrack) {
        await camera.sender.replaceTrack(videoTrack);
        if (this.localStream) camera.sender.setStreams?.(this.localStream);
        camera.direction = 'sendrecv';
      } else {
        // Answering a video call audio-only: still receive the caller's camera.
        camera.direction = 'recvonly';
      }
    }
  }

  /** The remote description is in place: apply the candidates that arrived before it. */
  private async onRemoteDescriptionApplied(): Promise<void> {
    this.remoteDescriptionApplied = true;
    const queued = this.pendingRemoteCandidates;
    this.pendingRemoteCandidates = [];
    for (const candidate of queued) await this.addRemoteCandidate(candidate);
  }

  private async addRemoteCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    try {
      await this.pc?.addIceCandidate(candidate);
    } catch {
      // One unusable candidate must not stop the others (and is not worth an error toast).
    }
  }

  private rtcConfig(iceConfig: IceServerConfig | null): RTCConfiguration {
    return {
      iceServers: (iceConfig?.iceServers ?? []).map((server) => ({
        urls: server.urls,
        username: server.username ?? undefined,
        credential: server.credential ?? undefined,
      })),
      // Relay-only: the privacy guarantee. The server returns "relay"; we also hard-default to it.
      iceTransportPolicy: (iceConfig?.iceTransportPolicy as RTCIceTransportPolicy) ?? 'relay',
    };
  }

  private onLocalCandidate(candidate: RTCIceCandidate | null): void {
    if (!candidate || !candidate.candidate) return;
    // Second guard behind iceTransportPolicy: never leak a host/srflx candidate (§9.2).
    if (!isRelayCandidate({ candidate: candidate.candidate })) return;
    // Buffer every relay candidate. Before trickling is ready they either already ride in the SDP
    // (cleared once the SDP is read) or are sent the moment the peer is listening.
    this.pendingCandidates.push({
      candidate: candidate.candidate,
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
    });
    if (this.trickleReady && this.peerDeviceId && !this.iceBatchTimer) {
      this.iceBatchTimer = setTimeout(() => void this.flushCandidates(), ICE_BATCH_MS);
    }
  }

  private async flushCandidates(): Promise<void> {
    if (this.iceBatchTimer) {
      clearTimeout(this.iceBatchTimer);
      this.iceBatchTimer = null;
    }
    if (!this.trickleReady || !this.pendingCandidates.length || !this.peerDeviceId) return;
    const candidates = this.pendingCandidates;
    this.pendingCandidates = [];
    try {
      await this.sendSignalToPeerDevice({ t: 'ice', candidates });
    } catch (error) {
      this.reportError(error);
    }
  }

  private onRemoteTrack(event: RTCTrackEvent): void {
    const track = event.track;
    // The pre-negotiated screen transceiver carries the peer's shared screen; everything else is
    // the camera / mic the UI renders as the remote participant. On the callee, ontrack fires during
    // setRemoteDescription, before screenTransceiver is adopted, so the offer's mid decides.
    if (this.isScreenTransceiver(event.transceiver)) {
      const stream = new MediaStream([track]);
      this.remoteScreenStream = stream;
      this.handlers.onScreenStream?.(stream);
      track.onended = () => {
        if (this.remoteScreenStream === stream) this.remoteScreenStream = null;
        this.handlers.onScreenStream?.(null);
        if (this.screenShareState === 'receiving') this.setScreenShareState('none');
      };
      return;
    }
    // A new MediaStream object each time, so <video>/<audio> re-bind and pick up the new track.
    this.remoteStream = new MediaStream([...this.remoteStream.getTracks(), track]);
    this.handlers.onRemoteStream?.(this.remoteStream);
  }

  private isScreenTransceiver(transceiver: RTCRtpTransceiver | null | undefined): boolean {
    if (!transceiver) return false;
    if (this.screenTransceiver && transceiver === this.screenTransceiver) return true;
    return this.screenMid !== null && transceiver.mid === this.screenMid;
  }

  private onConnectionStateChange(): void {
    const state = this.pc?.connectionState;
    if (state === 'connected') {
      if (this.state !== 'connected') this.setState('connected');
      this.setReconnecting(false);
      this.startHeartbeat();
    } else if (state === 'disconnected') {
      // A transient outage: the browser may recover on its own; show it instead of "connected".
      if (this.state === 'connected') this.setReconnecting(true);
    } else if (state === 'failed') {
      if (this.state === 'connected') this.setReconnecting(true);
      void this.restartIce();
    }
  }

  private setReconnecting(reconnecting: boolean): void {
    if (this.reconnecting === reconnecting || (reconnecting && this.hasEnded())) return;
    this.reconnecting = reconnecting;
    this.handlers.onReconnectingChange?.(reconnecting);
  }

  isReconnecting(): boolean {
    return this.reconnecting;
  }

  // ── Control channel (screen share + captions hook) ──────────────────────────

  private wireControlChannel(channel: RTCDataChannel): void {
    try {
      // Binary frames (older iOS builds send control JSON as binary) arrive as ArrayBuffer, not Blob.
      channel.binaryType = 'arraybuffer';
    } catch {
      /* not settable here; Blob frames are still decoded below */
    }
    channel.onopen = () => {
      void this.advertiseCapabilities();
      // The caption layer (§12) may now start sending/receiving over this same channel.
      this.handlers.onControlChannelOpen?.();
    };
    channel.onmessage = (event) => this.onControlData(event.data);
  }

  /**
   * The opening `capabilities` message (§12.3): screen-share flags plus `translatePairs`. The pair
   * probe is on-device and bounded by {@link CAPABILITIES_PROBE_TIMEOUT_MS}; without it (or on error /
   * timeout) the list is empty, and the message is still sent.
   */
  private async advertiseCapabilities(): Promise<void> {
    let translatePairs: TranslatePair[] = [];
    const probe = this.deps.getTranslatePairs;
    if (probe) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const timeout = new Promise<TranslatePair[]>((resolve) => {
          timer = setTimeout(() => resolve([]), CAPABILITIES_PROBE_TIMEOUT_MS);
        });
        translatePairs = await Promise.race([probe(), timeout]);
      } catch {
        translatePairs = [];
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (this.hasEnded()) return;
    }
    this.sendControl({
      type: 'capabilities',
      v: CONTROL_VERSION,
      canSendScreen: this.canSendScreen(),
      canReceiveScreen: true,
      translatePairs,
    });
  }

  /** Text frames as-is; binary frames (ArrayBuffer, typed array or Blob) decoded as UTF-8 JSON. */
  private onControlData(data: unknown): void {
    if (typeof data === 'string') {
      this.onControlMessage(data);
    } else if (
      data instanceof ArrayBuffer ||
      ArrayBuffer.isView(data) ||
      Object.prototype.toString.call(data) === '[object ArrayBuffer]' // another realm's ArrayBuffer
    ) {
      this.onControlMessage(decodeUtf8(data as ArrayBuffer | ArrayBufferView));
    } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
      void data
        .arrayBuffer()
        .then((buffer) => {
          if (!this.hasEnded()) this.onControlMessage(decodeUtf8(buffer));
        })
        .catch(() => undefined);
    }
  }

  /**
   * Send a caption-family message (§12.3) to the one peer over the DTLS `control` channel. Used by
   * the on-device caption layer. The payload is E2EE end to end over the relay like every other
   * control message, so the backend never sees caption text. A no-op if the channel is not open.
   */
  sendCaptionControlMessage(message: object): void {
    this.sendControl(message as ControlMessage);
  }

  /** Whether the `control` channel is open (captions can flow). */
  isControlChannelOpen(): boolean {
    return this.controlChannel?.readyState === 'open';
  }

  private onControlMessage(data: string | null): void {
    let message: ControlMessage;
    try {
      message = JSON.parse(data ?? '') as ControlMessage;
    } catch {
      return; // Unknown / non-JSON control payloads are ignored (forward-compatibility).
    }
    if (message === null || typeof message !== 'object') return;
    // §12 captions / translation ride this same `control` channel. Forward caption-family messages
    // verbatim to the caption layer (which owns the §12.3 wire format); CallSession never reads the
    // caption TEXT, so the backend still cannot tell captions were used (§9.1 / D9).
    if (isCaptionWireType(message.type)) {
      this.handlers.onCaptionControlMessage?.(message);
      return;
    }
    switch (message.type) {
      case 'capabilities':
        break; // capability info; the UI reads canSendScreen() locally for now.
      case 'screen.request':
        if (message.shareId) {
          this.pendingShareId = message.shareId;
          this.armScreenRequestExpiry(message.shareId);
          this.handlers.onScreenShareRequest?.(message.shareId);
        }
        break;
      case 'screen.accept':
        if (message.shareId && message.shareId === this.pendingShareId) void this.beginSendingScreen();
        break;
      case 'screen.decline':
        if (message.shareId && message.shareId === this.pendingShareId) {
          this.clearScreenAcceptTimer();
          this.pendingShareId = null;
          this.setScreenShareState('none');
          this.reportError(new Error('Your match declined the screen share.'));
        }
        break;
      case 'screen.stopped':
        this.handlers.onScreenStream?.(null);
        if (this.screenShareState === 'receiving') this.setScreenShareState('none');
        break;
      case 'screen.stop-request':
        if (this.screenShareState === 'sending') this.stopScreenShare();
        break;
      default:
        break;
    }
  }

  private async beginSendingScreen(): Promise<void> {
    this.clearScreenAcceptTimer();
    if (!this.deps.getDisplayMedia) return;
    try {
      const stream = await this.deps.getDisplayMedia({ video: true, audio: false });
      this.displayStream = stream;
      const [screenTrack] = stream.getVideoTracks();
      if (!screenTrack) throw new Error('No screen track was captured.');
      screenTrack.onended = () => this.stopScreenShare();
      // §11.4: screen content is encoded for detail (readable text) rather than motion.
      if ('contentHint' in screenTrack) screenTrack.contentHint = 'detail';
      this.replaceScreenTrack(screenTrack);
      void applyScreenEncoding(this.screenTransceiver?.sender);
      this.setScreenShareState('sending');
    } catch (error) {
      for (const track of this.displayStream?.getTracks() ?? []) track.stop();
      this.displayStream = null;
      this.pendingShareId = null;
      this.setScreenShareState('none');
      // The peer already accepted and is showing the share area: tell it the share is not coming
      // (e.g. the screen picker was cancelled), or it waits on an empty "receiving" view.
      this.sendControl({ type: 'screen.stopped' });
      this.reportError(error);
    }
  }

  private replaceScreenTrack(track: MediaStreamTrack | null): void {
    void this.screenTransceiver?.sender.replaceTrack(track);
  }

  private sendControl(message: ControlMessage): void {
    if (this.controlChannel && this.controlChannel.readyState === 'open') {
      this.controlChannel.send(JSON.stringify(message));
    }
  }

  // ── ICE restart / refresh ────────────────────────────────────────────────────

  /**
   * Both sides refresh the ICE servers every 4 minutes and on a network change (§8.1). Only the
   * CALLER sends a restart offer; the callee just swaps in the fresh TURN credentials, so its
   * candidates for the caller's next restart are gathered with live ones.
   */
  private startIceRefresh(): void {
    if (!this.iceRefreshTimer) {
      this.iceRefreshTimer = setInterval(() => void this.onIceRefreshDue(), ICE_REFRESH_INTERVAL_MS);
    }
    if (!this.stopNetworkWatch && this.deps.onNetworkChange) {
      this.stopNetworkWatch = this.deps.onNetworkChange(() => void this.onIceRefreshDue());
    }
  }

  private async onIceRefreshDue(): Promise<void> {
    if (!this.pc || this.hasEnded()) return;
    // The caller restarts only once the answer is applied: restarting a still-ringing offer would
    // leave the callee answering credentials we no longer use.
    if (this.role === 'caller' && this.remoteDescriptionApplied) {
      await this.restartIce();
      return;
    }
    try {
      await this.refreshIceServers();
    } catch {
      /* background refresh: the current credentials stay in use; the next tick retries */
    }
  }

  /**
   * Fetches fresh ICE servers and applies them to the live connection without renegotiating. Keeps
   * every other setting of the connection and the relay-only policy. Returns whether it applied.
   */
  private async refreshIceServers(): Promise<boolean> {
    const pc = this.pc;
    if (!pc || this.hasEnded() || !this.selfDeviceId) return false;
    const iceConfig = await this.deps.api.getIceServers(this.matchId, this.selfDeviceId);
    if (!iceConfig || this.pc !== pc || this.hasEnded()) return false;
    const fresh = this.rtcConfig(iceConfig);
    pc.setConfiguration({
      ...(pc.getConfiguration?.() ?? {}),
      iceServers: fresh.iceServers,
      iceTransportPolicy: fresh.iceTransportPolicy,
    });
    this.iceConfigFetchedAt = this.now();
    return true;
  }

  private async restartIce(): Promise<void> {
    if (!this.pc || this.role !== 'caller' || this.state === 'ended' || !this.selfDeviceId) return;
    if (this.iceRestartInFlight) return; // e.g. a network change and a failure at the same moment
    this.iceRestartInFlight = true;
    try {
      await this.refreshIceServers();
      if (!this.pc || this.hasEnded()) return;
      const offer = await this.pc.createOffer({ iceRestart: true });
      await this.pc.setLocalDescription(offer);
      await this.sendSignalToPeerDevice({ t: 'restart-offer', sdp: offer.sdp ?? '' });
    } catch (error) {
      this.reportError(error);
    } finally {
      this.iceRestartInFlight = false;
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  // ── Heartbeat ────────────────────────────────────────────────────────────────

  private startHeartbeat(): void {
    if (this.heartbeatTimer || !this.callId) return;
    void this.sendHeartbeat();
    this.heartbeatTimer = setInterval(() => void this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
  }

  private async sendHeartbeat(): Promise<void> {
    if (!this.callId) return;
    try {
      const call = await this.deps.api.heartbeatCall(this.callId);
      if (call.status === 'ENDED') this.finish(call.endReason ?? null);
    } catch (error) {
      this.reportError(error);
    }
  }

  // ── Signalling helpers ─────────────────────────────────────────────────────────

  private async sendSignalToPeerDevice(signal: {
    t: 'ice' | 'restart-offer' | 'restart-answer';
    sdp?: string;
    candidates?: CallIceCandidate[];
  }): Promise<void> {
    if (!this.callId || !this.peerDeviceId || !this.selfDeviceId) return;
    const ciphertext = await this.deps.crypto.sealCallSignalToDevice(
      this.peerId,
      this.matchId,
      this.peerDeviceId,
      frameCallSignal({ ...signal, callId: this.callId })
    );
    await this.deps.api.relayCallSignal({
      matchId: this.matchId,
      callId: this.callId,
      toUserId: this.peerId,
      toDeviceId: this.peerDeviceId,
      fromDeviceId: this.selfDeviceId,
      ciphertext,
    });
  }

  private waitForIceGathering(): Promise<void> {
    const pc = this.pc;
    if (!pc || pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        pc.removeEventListener?.('icegatheringstatechange', check);
        resolve();
      };
      const check = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      // Gather for up to ~1 s, then send whatever relay candidates we have (§6.1).
      const timer = setTimeout(done, 1_000);
      pc.addEventListener?.('icegatheringstatechange', check);
    });
  }

  private async updateSas(): Promise<void> {
    if (!this.localFingerprint || !this.remoteFingerprint || !this.callId) return;
    const callerFp = this.role === 'caller' ? this.localFingerprint : this.remoteFingerprint;
    const calleeFp = this.role === 'caller' ? this.remoteFingerprint : this.localFingerprint;
    try {
      this.sas = await computeSas(callerFp, calleeFp, this.callId);
      this.handlers.onSasChange?.(this.sas);
    } catch (error) {
      this.reportError(error);
    }
  }

  private async onRingTimeout(): Promise<void> {
    if (this.state !== 'ringing' || !this.callId) return;
    try {
      await this.deps.api.endCall(this.callId, 'MISSED');
    } catch (error) {
      this.reportError(error);
    } finally {
      this.finish('MISSED');
    }
  }

  // ── State + teardown ──────────────────────────────────────────────────────────

  /**
   * Whether the call has ended. A method (not an inline `this.state` read) so the check after an
   * `await` is not narrowed away: a hang-up can land while any async step is in flight.
   */
  private hasEnded(): boolean {
    return this.state === 'ended';
  }

  private setState(state: CallSessionState): void {
    if (this.state === state || this.state === 'ended') return;
    this.state = state;
    this.handlers.onStateChange?.(state);
  }

  private setScreenShareState(state: ScreenShareState): void {
    if (this.screenShareState === state) return;
    this.screenShareState = state;
    this.handlers.onScreenShareStateChange?.(state);
  }

  private fail(error: unknown): void {
    if (this.state === 'ended') return; // e.g. the user hung up while a step was still in flight
    this.reportError(error);
    // Tell the server, so the other side stops ringing / connecting now rather than at the sweeper.
    // It normalizes the reason (a ringing callee's FAILED becomes DECLINED).
    if (this.callId) void this.deps.api.endCall(this.callId, 'FAILED').catch(() => undefined);
    this.finish('FAILED');
  }

  private reportError(error: unknown): void {
    this.handlers.onError?.(error instanceof Error ? error : new Error(String(error)));
  }

  /** Tear everything down exactly once. Safe to call from any path (ENDED event, hangup, error). */
  private finish(reason: CallEndReason | null): void {
    if (this.state === 'ended') return;
    this.endReason = reason;
    this.state = 'ended';

    this.clearRingTimer();
    this.clearScreenAcceptTimer();
    this.clearScreenRequestTimer();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.iceRefreshTimer) clearInterval(this.iceRefreshTimer);
    if (this.iceBatchTimer) clearTimeout(this.iceBatchTimer);
    this.heartbeatTimer = this.iceRefreshTimer = this.iceBatchTimer = null;
    this.stopNetworkWatch?.();
    this.stopNetworkWatch = null;
    this.reconnecting = false;

    for (const track of this.localStream?.getTracks() ?? []) track.stop();
    for (const track of this.displayStream?.getTracks() ?? []) track.stop();
    this.localStream = null;
    this.displayStream = null;

    try {
      this.controlChannel?.close();
    } catch {
      /* already closing */
    }
    try {
      this.pc?.close();
    } catch {
      /* already closed */
    }
    this.pc = null;

    this.handlers.onStateChange?.('ended');
    this.handlers.onEnded?.(reason);
  }

  private clearRingTimer(): void {
    if (this.ringTimer) {
      clearTimeout(this.ringTimer);
      this.ringTimer = null;
    }
  }

  /**
   * RECEIVER: the sharer stops waiting after {@link SCREEN_ACCEPT_TIMEOUT_MS}; drop our prompt a
   * little before that so a late accept cannot leave us "receiving" a share that never starts.
   */
  private armScreenRequestExpiry(shareId: string): void {
    this.clearScreenRequestTimer();
    this.screenRequestTimer = setTimeout(() => {
      this.screenRequestTimer = null;
      if (this.state !== 'ended') this.handlers.onScreenShareRequestExpired?.(shareId);
    }, Math.max(0, SCREEN_ACCEPT_TIMEOUT_MS - SCREEN_REQUEST_EXPIRY_MARGIN_MS));
  }

  private clearScreenRequestTimer(): void {
    if (this.screenRequestTimer) {
      clearTimeout(this.screenRequestTimer);
      this.screenRequestTimer = null;
    }
  }

  private clearScreenAcceptTimer(): void {
    if (this.screenAcceptTimer) {
      clearTimeout(this.screenAcceptTimer);
      this.screenAcceptTimer = null;
    }
  }

  private randomId(): string {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
}

function decodeUtf8(data: ArrayBuffer | ArrayBufferView): string | null {
  try {
    return new TextDecoder('utf-8').decode(data);
  } catch {
    return null;
  }
}

/** Cold-start recovery (§8.1): returns the user's live call after an app restart, or null. */
export async function recoverActiveCall(api: Pick<CallSessionApi, 'getActiveCall'>): Promise<Call | null> {
  return api.getActiveCall();
}

/** §11.4 screen-share limits: about 1.2 Mbps, up to 15 fps. */
export const SCREEN_MAX_BITRATE_BPS = 1_200_000;
export const SCREEN_MAX_FRAMERATE = 15;

/**
 * Applies the §11.4 screen-share encoding to the screen sender: keep resolution (text stays readable)
 * and give up frame rate, capped at {@link SCREEN_MAX_BITRATE_BPS} and {@link SCREEN_MAX_FRAMERATE}.
 * Best effort: a browser that rejects a parameter keeps its defaults, and the share still works.
 */
export async function applyScreenEncoding(sender: RTCRtpSender | null | undefined): Promise<void> {
  if (!sender || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
    return;
  }
  try {
    const params = sender.getParameters() as RTCRtpSendParameters & {
      degradationPreference?: string;
    };
    if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
    for (const encoding of params.encodings) {
      encoding.maxBitrate = SCREEN_MAX_BITRATE_BPS;
      encoding.maxFramerate = SCREEN_MAX_FRAMERATE;
    }
    params.degradationPreference = 'maintain-resolution';
    await sender.setParameters(params);
  } catch {
    // Not supported by this browser (or the sender has no track yet): defaults apply.
  }
}
