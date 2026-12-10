import { GraphQLOperationError } from '../api/graphql-error';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAPABILITIES_PROBE_TIMEOUT_MS,
  CallSession,
  SCREEN_MAX_BITRATE_BPS,
  SCREEN_MAX_FRAMERATE,
  applyScreenEncoding,
  ICE_REFRESH_INTERVAL_MS,
  RING_TIMEOUT_MS,
  SCREEN_ACCEPT_TIMEOUT_MS,
  SCREEN_REQUEST_EXPIRY_MARGIN_MS,
  type CallSessionApi,
  type CallSessionCrypto,
  type CallSessionDeps,
  type CallSessionHandlers,
} from '../lib/call-session';
import { frameCallSignal } from '../lib/call-signal';
import type { Call, CallEvent, IceServerConfig } from '../api/calls';

/**
 * CallSession behaviour, driven entirely through injected fakes — a fake RTCPeerConnection, a fake
 * CallApi and a fake crypto port. No real WebRTC, so these run under Node. Covers the §8.1 caller and
 * callee flows: happy path, callee accept, answered-elsewhere, busy, the 45 s ring timeout, remote
 * ENDED teardown, and the §11 screen-share request/accept/decline handshake.
 *
 * The fake crypto is deliberately an identity transform (seal = tag the plaintext, open = recover it),
 * so a test can assert WHICH device a signal was sealed to and can hand the session a readable signal
 * without real keys. The real crypto is covered by chat-wire-v2.test.ts and chat-encryption.
 */

const FP_LINE = (fp: string) => `a=fingerprint:sha-256 ${fp}`;
const OFFER_SDP = ['v=0', FP_LINE('AA:BB:CC:DD:EE:FF'), 'a=setup:actpass'].join('\r\n');
const ANSWER_SDP = ['v=0', FP_LINE('11:22:33:44:55:66'), 'a=setup:active'].join('\r\n');

// ── Minimal MediaStream / track fakes (Node has no WebRTC media types) ─────────────────────────────
class FakeTrack {
  enabled = true;
  readonly kind: string;
  onended: (() => void) | null = null;
  stopped = false;
  constructor(kind: string) {
    this.kind = kind;
  }
  stop() {
    this.stopped = true;
  }
}
class FakeMediaStream {
  private readonly tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  addTrack(t: FakeTrack) {
    this.tracks.push(t);
  }
}

class FakeDataChannel {
  readyState: 'connecting' | 'open' | 'closed' = 'open';
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  readonly sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 'closed';
  }
  emit(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

class FakeSender {
  track: FakeTrack | null = null;
  replaceTrack = vi.fn(async (track: FakeTrack | null) => {
    this.track = track;
  });
  setStreams = vi.fn();
}

class FakeTransceiver {
  readonly sender = new FakeSender();
  readonly receiver: { track: FakeTrack };
  direction = 'sendrecv';
  constructor(
    public readonly label: string,
    public readonly mid: string | null = null,
    receiveTrack: FakeTrack = new FakeTrack(label)
  ) {
    this.receiver = { track: receiveTrack };
    if (mid !== null) this.direction = 'recvonly';
  }
}

let dataChannels: FakeDataChannel[] = [];

class FakePeerConnection {
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  iceGatheringState = 'complete';
  connectionState: RTCPeerConnectionState = 'new';
  configured: RTCConfiguration;
  closed = false;

  onicecandidate: ((e: { candidate: RTCIceCandidate | null }) => void) | null = null;
  ontrack: ((e: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  readonly transceivers: FakeTransceiver[] = [];
  /** Transceivers created by applying a remote offer (see setRemoteDescription). */
  readonly offerTransceivers: FakeTransceiver[] = [];
  readonly added: FakeTrack[] = [];
  readonly iceCandidates: RTCIceCandidateInit[] = [];

  constructor(config: RTCConfiguration) {
    this.configured = config;
  }
  async createOffer() {
    return { type: 'offer', sdp: OFFER_SDP };
  }
  async createAnswer() {
    return { type: 'answer', sdp: ANSWER_SDP };
  }
  async setLocalDescription(desc: { type: string; sdp?: string }) {
    this.localDescription = { type: desc.type, sdp: desc.sdp ?? (desc.type === 'offer' ? OFFER_SDP : ANSWER_SDP) };
  }
  async setRemoteDescription(desc: { type: string; sdp: string }) {
    this.remoteDescription = { type: desc.type, sdp: desc.sdp };
    if (desc.type !== 'offer') return;
    // Like a browser: every m-section of a remote offer gets a transceiver (recvonly by default), and
    // ontrack fires for each one the offerer sends on.
    let index = 0;
    for (const section of desc.sdp.split(/\r?\n(?=m=)/).filter((s) => s.startsWith('m='))) {
      const kind = section.slice(2, section.indexOf(' '));
      if (kind !== 'audio' && kind !== 'video') continue;
      const mid = /a=mid:(\S+)/.exec(section)?.[1] ?? String(index);
      const tx = new FakeTransceiver(kind, mid, new FakeTrack(kind));
      this.offerTransceivers.push(tx);
      this.ontrack?.({ track: tx.receiver.track, transceiver: tx } as unknown as RTCTrackEvent);
      index += 1;
    }
  }
  getTransceivers() {
    return this.offerTransceivers as unknown as RTCRtpTransceiver[];
  }
  addTrack(track: FakeTrack) {
    this.added.push(track);
    return new FakeSender();
  }
  addTransceiver(trackOrKind: FakeTrack | string, _init?: RTCRtpTransceiverInit) {
    const label = typeof trackOrKind === 'string' ? trackOrKind : trackOrKind.kind;
    const tx = new FakeTransceiver(label);
    this.transceivers.push(tx);
    return tx as unknown as RTCRtpTransceiver;
  }
  createDataChannel(_label: string) {
    const channel = new FakeDataChannel();
    dataChannels.push(channel);
    return channel as unknown as RTCDataChannel;
  }
  async addIceCandidate(c: RTCIceCandidateInit) {
    this.iceCandidates.push(c);
  }
  setConfiguration(c: RTCConfiguration) {
    this.configured = c;
  }
  getConfiguration() {
    return this.configured;
  }
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.closed = true;
  }
  // Test helpers:
  emitConnectionState(state: RTCPeerConnectionState) {
    this.connectionState = state;
    this.onconnectionstatechange?.();
  }
}

// ── Fakes for api + crypto ─────────────────────────────────────────────────────────────────────────

function makeCall(overrides: Partial<Call>): Call {
  return {
    callId: 'call1',
    matchId: 'match1',
    callerId: 'caller',
    calleeId: 'callee',
    callerDeviceId: 'caller-dev',
    media: 'AUDIO',
    status: 'RINGING',
    createdAt: 1000,
    durationMs: 0,
    ...overrides,
  };
}

function makeApi(overrides: Partial<CallSessionApi> = {}): CallSessionApi {
  return {
    getIceServers: vi.fn(async () => ({ iceServers: [], ttlSeconds: 300, iceTransportPolicy: 'relay' })),
    startCall: vi.fn(async () => makeCall({ status: 'RINGING', callerDeviceId: 'self-dev' })),
    acceptCall: vi.fn(async () => makeCall({ status: 'ACCEPTED' })),
    declineCall: vi.fn(async () => makeCall({ status: 'ENDED', endReason: 'DECLINED' })),
    endCall: vi.fn(async () => makeCall({ status: 'ENDED', endReason: 'HANGUP' })),
    heartbeatCall: vi.fn(async () => makeCall({ status: 'CONNECTED' })),
    relayCallSignal: vi.fn(async () => undefined),
    getCall: vi.fn(async () => makeCall({ status: 'RINGING' })),
    getActiveCall: vi.fn(async () => null),
    ...overrides,
  };
}

const crypto: CallSessionCrypto = {
  callDeviceId: vi.fn(async () => 'self-dev'),
  sealCallSignalToPeer: vi.fn(async (_p, _m, plaintext) => `peer|${plaintext}`),
  sealCallSignalToDevice: vi.fn(async (_p, _m, dev, plaintext) => `dev:${dev}|${plaintext}`),
  // Identity open: strip our test seal tags, otherwise return as-is (events carry raw frames).
  openCallSignal: vi.fn(async (_m, ciphertext: string) => {
    const bar = ciphertext.indexOf('|');
    return bar >= 0 ? ciphertext.slice(bar + 1) : ciphertext;
  }),
};

function makeDeps(api: CallSessionApi, withDisplay = false): CallSessionDeps {
  const deps: CallSessionDeps = {
    api,
    crypto,
    createPeerConnection: (config) => new FakePeerConnection(config) as unknown as RTCPeerConnection,
    getUserMedia: vi.fn(async (constraints) => {
      const tracks = [new FakeTrack('audio')];
      if (constraints.video) tracks.push(new FakeTrack('video'));
      return new FakeMediaStream(tracks) as unknown as MediaStream;
    }),
  };
  if (withDisplay) {
    deps.getDisplayMedia = vi.fn(async () => new FakeMediaStream([new FakeTrack('video')]) as unknown as MediaStream);
  }
  return deps;
}

beforeEach(() => {
  dataChannels = [];
  (globalThis as unknown as { MediaStream: unknown }).MediaStream = FakeMediaStream;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('CallSession — caller happy path', () => {
  it('builds an offer, starts RINGING, and connects on ACCEPTED', async () => {
    const api = makeApi();
    const states: string[] = [];
    const handlers: CallSessionHandlers = { onStateChange: (s) => states.push(s) };
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
      handlers,
    });

    await session.start();

    expect(api.startCall).toHaveBeenCalledOnce();
    // The offer was sealed to ALL peer devices (not to a single device).
    expect(crypto.sealCallSignalToPeer).toHaveBeenCalledOnce();
    const offerCiphertext = (api.startCall as ReturnType<typeof vi.fn>).mock.calls[0][3] as string;
    expect(offerCiphertext.startsWith('peer|')).toBe(true);
    expect(session.getState()).toBe('ringing');

    // Callee answers.
    const answerFrame = frameCallSignal({ t: 'answer', callId: 'call1', sdp: ANSWER_SDP });
    await session.handleEvent({
      kind: 'ACCEPTED',
      callId: 'call1',
      matchId: 'match1',
      userId: 'caller',
      fromDeviceId: 'callee-dev',
      ciphertext: answerFrame,
      at: 2000,
    } as CallEvent);

    expect(session.getState()).toBe('connecting');

    // Media comes up.
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    pc.emitConnectionState('connected');
    await flush();

    expect(session.getState()).toBe('connected');
    expect(api.heartbeatCall).toHaveBeenCalledWith('call1');
    expect(states).toContain('ringing');
    expect(states).toContain('connected');
  });

  it('ends as BUSY when startCall returns ENDED/BUSY', async () => {
    const api = makeApi({
      startCall: vi.fn(async () => makeCall({ status: 'ENDED', endReason: 'BUSY' })),
    });
    const ended = vi.fn();
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
      handlers: { onEnded: ended },
    });

    await session.start();

    expect(session.getState()).toBe('ended');
    expect(ended).toHaveBeenCalledWith('BUSY');
  });

  it('ends the ring as MISSED after 45 s with no answer', async () => {
    vi.useFakeTimers();
    const api = makeApi();
    const ended = vi.fn();
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
      handlers: { onEnded: ended },
    });

    await session.start();
    expect(session.getState()).toBe('ringing');

    await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS + 10);

    expect(api.endCall).toHaveBeenCalledWith('call1', 'MISSED');
    expect(ended).toHaveBeenCalledWith('MISSED');
    expect(session.getState()).toBe('ended');
  });
});

describe('CallSession — callee', () => {
  it('fetches the offer, answers sealed to the caller device, and goes connecting', async () => {
    const api = makeApi({
      getCall: vi.fn(async () =>
        makeCall({
          status: 'RINGING',
          callerDeviceId: 'caller-dev',
          offerCiphertext: frameCallSignal({ t: 'offer', callId: 'call1', sdp: OFFER_SDP }),
        })
      ),
    });
    const session = new CallSession(makeDeps(api), {
      role: 'callee',
      selfUserId: 'callee',
      peerId: 'caller',
      matchId: 'match1',
      media: 'AUDIO',
      callId: 'call1',
      callerDeviceId: 'caller-dev',
    });

    await session.accept();

    expect(api.acceptCall).toHaveBeenCalledOnce();
    const [, deviceId, answerCiphertext] = (api.acceptCall as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(deviceId).toBe('self-dev');
    // The answer was sealed to EXACTLY the caller's device.
    expect(answerCiphertext).toContain('dev:caller-dev|');
    expect(session.getState()).toBe('connecting');
  });

  it('declines a ringing call', async () => {
    const api = makeApi();
    const ended = vi.fn();
    const session = new CallSession(makeDeps(api), {
      role: 'callee',
      selfUserId: 'callee',
      peerId: 'caller',
      matchId: 'match1',
      media: 'AUDIO',
      callId: 'call1',
      handlers: { onEnded: ended },
    });

    await session.decline();

    expect(api.declineCall).toHaveBeenCalledWith('call1');
    expect(ended).toHaveBeenCalledWith('DECLINED');
    expect(session.getState()).toBe('ended');
  });

  it('stops ringing on ANSWERED_ELSEWHERE from another device', async () => {
    const api = makeApi();
    const ended = vi.fn();
    const session = new CallSession(makeDeps(api), {
      role: 'callee',
      selfUserId: 'callee',
      peerId: 'caller',
      matchId: 'match1',
      media: 'AUDIO',
      callId: 'call1',
      handlers: { onEnded: ended },
    });

    await session.handleEvent({
      kind: 'ANSWERED_ELSEWHERE',
      callId: 'call1',
      matchId: 'match1',
      userId: 'callee',
      fromDeviceId: 'other-dev',
      at: 1,
    } as CallEvent);

    expect(ended).toHaveBeenCalledWith('ANSWERED_ELSEWHERE');
    expect(session.getState()).toBe('ended');
  });

  it('ignores ANSWERED_ELSEWHERE from its own accepting device', async () => {
    const api = makeApi({
      getCall: vi.fn(async () =>
        makeCall({
          callerDeviceId: 'caller-dev',
          offerCiphertext: frameCallSignal({ t: 'offer', callId: 'call1', sdp: OFFER_SDP }),
        })
      ),
    });
    const session = new CallSession(makeDeps(api), {
      role: 'callee',
      selfUserId: 'callee',
      peerId: 'caller',
      matchId: 'match1',
      media: 'AUDIO',
      callId: 'call1',
      callerDeviceId: 'caller-dev',
    });

    await session.accept(); // sets selfDeviceId = 'self-dev'
    await session.handleEvent({
      kind: 'ANSWERED_ELSEWHERE',
      callId: 'call1',
      matchId: 'match1',
      userId: 'callee',
      fromDeviceId: 'self-dev',
      at: 1,
    } as CallEvent);

    expect(session.getState()).toBe('connecting'); // not ended
  });
});

describe('CallSession — teardown', () => {
  it('tears down on a remote ENDED event', async () => {
    const api = makeApi();
    const ended = vi.fn();
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
      handlers: { onEnded: ended },
    });

    await session.start();
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;

    await session.handleEvent({
      kind: 'ENDED',
      callId: 'call1',
      matchId: 'match1',
      userId: 'caller',
      endReason: 'HANGUP',
      at: 3000,
    } as CallEvent);

    expect(session.getState()).toBe('ended');
    expect(ended).toHaveBeenCalledWith('HANGUP');
    expect(pc.closed).toBe(true);
  });
});

describe('CallSession — screen share (§11)', () => {
  async function connectedCaller(withDisplay: boolean) {
    const api = makeApi();
    const requests: string[] = [];
    const session = new CallSession(makeDeps(api, withDisplay), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onScreenShareRequest: (id) => requests.push(id) },
    });
    await session.start();
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    return { session, api, pc, requests, channel: dataChannels[0] };
  }

  it('RECEIVER: surfaces an incoming request and declines it over the control channel', async () => {
    const { session, requests, channel } = await connectedCaller(false);

    channel.emit({ type: 'screen.request', shareId: 'share-1' });
    expect(requests).toEqual(['share-1']);

    session.declineScreenShare('share-1');
    const declined = channel.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'screen.decline');
    expect(declined).toMatchObject({ type: 'screen.decline', shareId: 'share-1' });
  });

  it('RECEIVER: accepting marks the share as receiving', async () => {
    const { session, channel } = await connectedCaller(false);
    channel.emit({ type: 'screen.request', shareId: 'share-2' });
    session.acceptScreenShare('share-2');
    expect(session.getScreenShareState()).toBe('receiving');
    const accept = channel.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'screen.accept');
    expect(accept).toMatchObject({ type: 'screen.accept', shareId: 'share-2' });
  });

  it('SHARER: requests, and on the peer accepting begins sending the display track', async () => {
    const { session, pc, channel } = await connectedCaller(true);

    await session.startScreenShare();
    expect(session.getScreenShareState()).toBe('requesting');
    const request = channel.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'screen.request');
    expect(request?.type).toBe('screen.request');

    channel.emit({ type: 'screen.accept', shareId: request.shareId });
    await flush();

    expect(session.getScreenShareState()).toBe('sending');
    const screenTx = pc.transceivers.find((t) => t.label === 'video' && t.sender.replaceTrack.mock.calls.length > 0);
    expect(screenTx).toBeDefined();
  });

  it('SHARER: a peer decline reports the outcome (no error toast) and resets the state', async () => {
    const { session, channel } = await connectedCaller(true);
    const errors: Error[] = [];
    const outcomes: string[] = [];
    const handlers = (session as unknown as { handlers: CallSessionHandlers }).handlers;
    handlers.onError = (e) => errors.push(e);
    handlers.onScreenShareOutcome = (o) => outcomes.push(o);

    await session.startScreenShare();
    const request = channel.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'screen.request');
    channel.emit({ type: 'screen.decline', shareId: request.shareId });

    expect(session.getScreenShareState()).toBe('none');
    expect(outcomes).toEqual(['declined']);
    expect(errors).toEqual([]);
  });
});

// ── Cross-platform interop and ICE ordering (the gamma call-test regressions) ─────────────────────

const RELAY = 'candidate:3 1 UDP 41885439 198.51.100.7 49152 typ relay raddr 203.0.113.5 rport 54321';
const rawOffer = (fields: Record<string, unknown>) =>
  String.fromCharCode(0x02) + JSON.stringify({ v: 1, t: 'offer', sdp: OFFER_SDP, ...fields });

function calleeWithOffer(offerCiphertext: string, api = makeApi(), media: 'AUDIO' | 'VIDEO' = 'AUDIO', handlers: CallSessionHandlers = {}) {
  const getCall = vi.fn(async () => makeCall({ status: 'RINGING', callerDeviceId: 'caller-dev', offerCiphertext }));
  api.getCall = getCall;
  const session = new CallSession(makeDeps(api), {
    role: 'callee',
    selfUserId: 'callee',
    peerId: 'caller',
    matchId: 'match1',
    media,
    callId: 'call1',
    callerDeviceId: 'caller-dev',
    handlers,
  });
  return { session, api };
}

describe('CallSession — offers from every platform', () => {
  it.each([
    ['Android (no callId)', {}],
    ['iOS (empty callId)', { callId: '' }],
    ['web ("pending")', { callId: 'pending' }],
  ])('answers an offer from %s', async (_label, fields) => {
    const { session, api } = calleeWithOffer(rawOffer(fields));

    await session.accept();

    expect(api.acceptCall).toHaveBeenCalledOnce();
    expect(session.getState()).toBe('connecting');
  });

  it('puts the callee camera on the offer camera m-section and adopts the last video m-section as the screen', async () => {
    const offerSdp = [
      'v=0',
      FP_LINE('AA:BB:CC:DD:EE:FF'),
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=mid:0',
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'a=mid:1',
      'm=video 9 UDP/TLS/RTP/SAVPF 96',
      'a=mid:2',
    ].join('\r\n');
    const remote: MediaStream[] = [];
    const screens: (MediaStream | null)[] = [];
    const { session } = calleeWithOffer(rawOffer({ sdp: offerSdp }), makeApi(), 'VIDEO', {
      onRemoteStream: (s) => remote.push(s),
      onScreenStream: (s) => screens.push(s),
    });

    await session.accept();

    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    const [, camera, screen] = pc.offerTransceivers;
    expect(camera.sender.replaceTrack).toHaveBeenCalledOnce();
    expect(camera.sender.track?.kind).toBe('video');
    expect(camera.direction).toBe('sendrecv');
    expect(screen.direction).toBe('sendrecv');
    expect(screen.sender.replaceTrack).not.toHaveBeenCalled();
    // The peer's camera feeds the remote stream; its idle screen m-section never does.
    const last = remote[remote.length - 1];
    expect(last.getVideoTracks()).toEqual([camera.receiver.track]);
    expect(screens).toHaveLength(1);
  });
});

describe('CallSession — ICE ordering', () => {
  it('callee buffers its ICE until acceptCall succeeded, then trickles it to the caller device', async () => {
    const api = makeApi();
    let relayedBeforeAccept = -1;
    const { session } = calleeWithOffer(rawOffer({}), api);
    api.acceptCall = vi.fn(async () => {
      const pc = (session as unknown as { pc: FakePeerConnection }).pc;
      pc.onicecandidate?.({ candidate: { candidate: RELAY, sdpMid: '0', sdpMLineIndex: 0 } as RTCIceCandidate });
      relayedBeforeAccept = (api.relayCallSignal as ReturnType<typeof vi.fn>).mock.calls.length;
      return makeCall({ status: 'ACCEPTED' });
    });

    await session.accept();

    expect(relayedBeforeAccept).toBe(0);
    expect(api.relayCallSignal).toHaveBeenCalledOnce();
    const params = (api.relayCallSignal as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(params).toMatchObject({ toDeviceId: 'caller-dev', toUserId: 'caller', fromDeviceId: 'self-dev' });
    expect(params.ciphertext).toContain(RELAY);
  });

  async function ringingCaller(api = makeApi()) {
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
    });
    await session.start();
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    return { session, api, pc };
  }

  const accepted = () =>
    ({
      kind: 'ACCEPTED',
      callId: 'call1',
      matchId: 'match1',
      userId: 'caller',
      fromDeviceId: 'callee-dev',
      ciphertext: frameCallSignal({ t: 'answer', callId: 'call1', sdp: ANSWER_SDP }),
      at: 2,
    }) as CallEvent;

  it('caller queues ICE that arrives before the answer and adds it once the answer is applied', async () => {
    const { session, pc } = await ringingCaller();

    // The callee trickled before our ACCEPTED event arrived.
    const early = session.handleEvent({
      kind: 'SIGNAL',
      callId: 'call1',
      matchId: 'match1',
      userId: 'caller',
      fromDeviceId: 'callee-dev',
      toDeviceId: 'self-dev',
      ciphertext: frameCallSignal({ t: 'ice', callId: 'call1', candidates: [{ candidate: RELAY, sdpMid: '0', sdpMLineIndex: 0 }] }),
      at: 1,
    } as CallEvent);
    await early;
    expect(pc.iceCandidates).toHaveLength(0);

    await session.handleEvent(accepted());

    expect(pc.iceCandidates).toEqual([{ candidate: RELAY, sdpMid: '0', sdpMLineIndex: 0 }]);
  });

  it('caller keeps a candidate gathered after the offer and trickles it once ACCEPTED', async () => {
    const { session, api, pc } = await ringingCaller();

    pc.onicecandidate?.({ candidate: { candidate: RELAY, sdpMid: '0', sdpMLineIndex: 0 } as RTCIceCandidate });
    expect(api.relayCallSignal).not.toHaveBeenCalled();

    await session.handleEvent(accepted());

    expect(api.relayCallSignal).toHaveBeenCalledOnce();
    const params = (api.relayCallSignal as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(params.toDeviceId).toBe('callee-dev');
    expect(params.ciphertext).toContain(RELAY);
  });
});

describe('CallSession — ending early', () => {
  it('a hang-up while startCall is in flight cancels the call on the server', async () => {
    let resolveStart: (call: Call) => void = () => {};
    const api = makeApi({
      startCall: vi.fn(() => new Promise<Call>((resolve) => (resolveStart = resolve))),
    });
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
    });

    const starting = session.start();
    await flush();
    await session.hangup();
    resolveStart(makeCall({ status: 'RINGING' }));
    await starting;

    expect(api.endCall).toHaveBeenCalledWith('call1', 'CANCELLED');
    expect(session.getState()).toBe('ended');
  });

  it('losing the accept race to another device stops quietly and never ends the call', async () => {
    const api = makeApi({
      acceptCall: vi.fn(async () => {
        throw new GraphQLOperationError('Call is no longer ringing', 'Conflict');
      }),
    });
    const ended = vi.fn();
    const errors = vi.fn();
    const { session } = calleeWithOffer(rawOffer({}), api, 'AUDIO', { onEnded: ended, onError: errors });

    await session.accept();

    expect(ended).toHaveBeenCalledWith('ANSWERED_ELSEWHERE');
    expect(errors).not.toHaveBeenCalled();
    // A FAILED end from here would hang up the call the other device just answered.
    expect(api.endCall).not.toHaveBeenCalled();
    expect(session.getState()).toBe('ended');
  });

  it('a failure tells the server so the peer stops ringing', async () => {
    const api = makeApi({
      acceptCall: vi.fn(async () => {
        throw new Error('network down');
      }),
    });
    const { session } = calleeWithOffer(rawOffer({}), api);

    await session.accept();

    expect(api.endCall).toHaveBeenCalledWith('call1', 'FAILED');
    expect(session.getState()).toBe('ended');
  });
});

describe('CallSession — self view starts with the camera', () => {
  it('caller: hands the local stream to the UI before the offer is built or the call is placed', async () => {
    const api = makeApi();
    const seen: { stream: MediaStream; localDescription: unknown; startCalls: number }[] = [];
    const session: CallSession = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: {
        onLocalStream: (stream) =>
          seen.push({
            stream,
            localDescription: (session as unknown as { pc: FakePeerConnection }).pc.localDescription,
            startCalls: (api.startCall as ReturnType<typeof vi.fn>).mock.calls.length,
          }),
      },
    });

    await session.start();

    expect(seen).toHaveLength(1);
    expect(seen[0].stream.getVideoTracks()).toHaveLength(1);
    expect(seen[0].localDescription).toBeNull();
    expect(seen[0].startCalls).toBe(0);
    expect(session.getState()).toBe('ringing');
  });

  it('callee: hands the local stream to the UI before the offer is applied or answered', async () => {
    const api = makeApi();
    const seen: { remoteDescription: unknown; acceptCalls: number }[] = [];
    let session: CallSession | null = null;
    ({ session } = calleeWithOffer(rawOffer({ callId: 'pending' }), api, 'VIDEO', {
      onLocalStream: () =>
        seen.push({
          remoteDescription: (session as unknown as { pc: FakePeerConnection }).pc.remoteDescription,
          acceptCalls: (api.acceptCall as ReturnType<typeof vi.fn>).mock.calls.length,
        }),
    }));

    await session.accept();

    expect(seen).toEqual([{ remoteDescription: null, acceptCalls: 0 }]);
    expect(session.getState()).toBe('connecting');
  });
});

describe('CallSession — hang-up while the devices are starting', () => {
  it('caller: releases the camera / mic that arrive after the hang-up and never places the call', async () => {
    let grant: (stream: MediaStream) => void = () => {};
    const api = makeApi();
    const deps = makeDeps(api);
    deps.getUserMedia = vi.fn(() => new Promise<MediaStream>((resolve) => (grant = resolve)));
    const localStreams: MediaStream[] = [];
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onLocalStream: (s) => localStreams.push(s) },
    });

    const starting = session.start();
    await flush(); // waiting on the camera / mic permission prompt
    await session.hangup();
    const tracks = [new FakeTrack('audio'), new FakeTrack('video')];
    grant(new FakeMediaStream(tracks) as unknown as MediaStream);
    await starting;

    expect(tracks.every((t) => t.stopped)).toBe(true);
    expect(localStreams).toHaveLength(0);
    expect(api.startCall).not.toHaveBeenCalled();
    expect(session.getState()).toBe('ended');
  });

  it('caller: a hang-up before the peer connection exists builds nothing and opens no device', async () => {
    let release: () => void = () => {};
    const api = makeApi({
      getIceServers: vi.fn(
        () =>
          new Promise<IceServerConfig>((resolve) => {
            release = () => resolve({ iceServers: [], ttlSeconds: 300, iceTransportPolicy: 'relay' });
          })
      ),
    });
    const deps = makeDeps(api);
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
    });

    const starting = session.start();
    await flush();
    await session.hangup();
    release();
    await starting;

    expect(deps.getUserMedia).not.toHaveBeenCalled();
    expect(api.startCall).not.toHaveBeenCalled();
  });
});

describe('CallSession — mute / camera pressed before the devices started', () => {
  it('applies them to the tracks that arrive afterwards', async () => {
    let grant: (stream: MediaStream) => void = () => {};
    const deps = makeDeps(makeApi());
    deps.getUserMedia = vi.fn(() => new Promise<MediaStream>((resolve) => (grant = resolve)));
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
    });

    const starting = session.start();
    await flush();
    session.toggleMute();
    session.toggleCamera();
    const audio = new FakeTrack('audio');
    const video = new FakeTrack('video');
    grant(new FakeMediaStream([audio, video]) as unknown as MediaStream);
    await starting;

    expect(audio.enabled).toBe(false);
    expect(video.enabled).toBe(false);
    expect(session.isMuted()).toBe(true);
  });
});

describe('CallSession — screen share follow-ups', () => {
  const OFFER_WITH_SCREEN = [
    'v=0',
    FP_LINE('AA:BB:CC:DD:EE:FF'),
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=mid:0',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=mid:1',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=mid:2',
  ].join('\r\n');

  async function connectedCallee(handlers: CallSessionHandlers = {}) {
    const { session } = calleeWithOffer(rawOffer({ sdp: OFFER_WITH_SCREEN }), makeApi(), 'VIDEO', handlers);
    await session.accept();
    return { session, channel: dataChannels[0] };
  }

  it('RECEIVER: a second share in the same call shows the peer screen again', async () => {
    const screens: (MediaStream | null)[] = [];
    const { session, channel } = await connectedCallee({ onScreenStream: (s) => screens.push(s) });
    const peerScreen = screens[0];
    expect(peerScreen).toBeTruthy();

    channel.emit({ type: 'screen.request', shareId: 's1' });
    session.acceptScreenShare('s1');
    channel.emit({ type: 'screen.stopped' });
    expect(screens[screens.length - 1]).toBeNull();

    channel.emit({ type: 'screen.request', shareId: 's2' });
    session.acceptScreenShare('s2');

    expect(session.getScreenShareState()).toBe('receiving');
    expect(screens[screens.length - 1]).toBe(peerScreen);
  });

  it('RECEIVER: an unanswered request expires just before the sharer gives up', async () => {
    vi.useFakeTimers();
    const expired: string[] = [];
    const { channel } = await connectedCallee({ onScreenShareRequestExpired: (id) => expired.push(id) });

    channel.emit({ type: 'screen.request', shareId: 's1' });
    vi.advanceTimersByTime(SCREEN_ACCEPT_TIMEOUT_MS - SCREEN_REQUEST_EXPIRY_MARGIN_MS - 1);
    expect(expired).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(expired).toEqual(['s1']);
  });

  it('RECEIVER: answering a request cancels its expiry', async () => {
    vi.useFakeTimers();
    const expired: string[] = [];
    const { session, channel } = await connectedCallee({ onScreenShareRequestExpired: (id) => expired.push(id) });

    channel.emit({ type: 'screen.request', shareId: 's1' });
    session.declineScreenShare('s1');
    vi.advanceTimersByTime(SCREEN_ACCEPT_TIMEOUT_MS);
    expect(expired).toEqual([]);
  });

  it('SHARER: a dismissed screen picker asks nothing of the peer and shows no error', async () => {
    const api = makeApi();
    const deps = makeDeps(api, true);
    deps.getDisplayMedia = vi.fn(async () => {
      throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    });
    const errors: Error[] = [];
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onError: (e) => errors.push(e) },
    });
    await session.start();
    const channel = dataChannels[0];

    await session.startScreenShare();

    expect(session.getScreenShareState()).toBe('none');
    expect(channel.sent.map((m) => JSON.parse(m).type)).not.toContain('screen.request');
    expect(errors).toEqual([]);
  });

  it('SHARER: macOS refusing screen recording explains where to allow it', async () => {
    const api = makeApi();
    const deps = makeDeps(api, true);
    deps.getDisplayMedia = vi.fn(async () => {
      throw Object.assign(new Error('Permission denied by system'), { name: 'NotAllowedError' });
    });
    const errors: Error[] = [];
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onError: (e) => errors.push(e) },
    });
    await session.start();
    await session.startScreenShare();
    expect(errors.map((e) => e.message).join(' ')).toMatch(/privacy settings/);
  });
});

// ── Screen share: capture first, inside the click (the desktop "user gesture" bug) ────────────────

describe('CallSession — screen share: the screen is picked inside the click, sent only after accept', () => {
  /** A getDisplayMedia whose picker the test resolves, with the captured tracks exposed. */
  function controllablePicker() {
    const tracks: FakeTrack[] = [];
    let resolve: (stream: MediaStream) => void = () => undefined;
    const getDisplayMedia = vi.fn(
      () =>
        new Promise<MediaStream>((r) => {
          resolve = r;
        })
    );
    const pick = () => {
      const track = new FakeTrack('video');
      tracks.push(track);
      resolve(new FakeMediaStream([track]) as unknown as MediaStream);
    };
    return { getDisplayMedia, pick, tracks };
  }

  async function sharer(handlers: CallSessionHandlers = {}) {
    const picker = controllablePicker();
    const deps = makeDeps(makeApi(), true);
    deps.getDisplayMedia = picker.getDisplayMedia as unknown as CallSessionDeps['getDisplayMedia'];
    const outcomes: string[] = [];
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onScreenShareOutcome: (o) => outcomes.push(o), ...handlers },
    });
    await session.start();
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    const channel = dataChannels[0];
    const sent = () => channel.sent.map((m) => JSON.parse(m));
    const request = () => sent().filter((m) => m.type === 'screen.request').pop();
    // The screen transceiver is the last one the caller created (audio track, camera, screen).
    const screenSender = () => pc.transceivers[pc.transceivers.length - 1].sender;
    return { session, picker, channel, sent, request, screenSender, outcomes };
  }

  it('calls getDisplayMedia synchronously, before startScreenShare returns (inside the gesture)', async () => {
    const { session, picker, request } = await sharer();
    const pending = session.startScreenShare();
    // Synchronous: no microtask has run yet, so this is still inside the click handler.
    expect(picker.getDisplayMedia).toHaveBeenCalledOnce();
    expect(picker.getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
    expect(session.getScreenShareState()).toBe('picking');
    // The peer is asked only after the user picked what to share.
    expect(request()).toBeUndefined();
    picker.pick();
    await pending;
    expect(request()).toMatchObject({ type: 'screen.request' });
    expect(session.getScreenShareState()).toBe('requesting');
  });

  it('sends no frames before screen.accept, then puts the captured track on the screen sender', async () => {
    const { session, picker, channel, request, screenSender, outcomes } = await sharer();
    const pending = session.startScreenShare();
    picker.pick();
    await pending;
    expect(screenSender().replaceTrack).not.toHaveBeenCalled();
    expect(picker.tracks[0].stopped).toBe(false);

    channel.emit({ type: 'screen.accept', shareId: request().shareId });

    expect(screenSender().replaceTrack).toHaveBeenCalledWith(picker.tracks[0]);
    expect(session.getScreenShareState()).toBe('sending');
    expect(outcomes).toEqual(['accepted']);
    // getDisplayMedia was not called again after the accept (that call is what browsers refused).
    expect(picker.getDisplayMedia).toHaveBeenCalledOnce();
  });

  it('stops the captured tracks on decline, and the sharer can ask again immediately', async () => {
    const { session, picker, channel, request, screenSender, outcomes } = await sharer();
    let pending = session.startScreenShare();
    picker.pick();
    await pending;
    channel.emit({ type: 'screen.decline', shareId: request().shareId });

    expect(picker.tracks[0].stopped).toBe(true);
    expect(screenSender().replaceTrack).not.toHaveBeenCalled();
    expect(outcomes).toEqual(['declined']);

    pending = session.startScreenShare();
    expect(picker.getDisplayMedia).toHaveBeenCalledTimes(2);
    picker.pick();
    await pending;
    const second = request();
    expect(session.getScreenShareState()).toBe('requesting');
    channel.emit({ type: 'screen.accept', shareId: second.shareId });
    expect(session.getScreenShareState()).toBe('sending');
  });

  it('stops the captured tracks on timeout, withdraws the request, and ignores a late accept', async () => {
    vi.useFakeTimers();
    const { session, picker, channel, sent, request, screenSender, outcomes } = await sharer();
    const pending = session.startScreenShare();
    picker.pick();
    await pending;
    const { shareId } = request();

    vi.advanceTimersByTime(SCREEN_ACCEPT_TIMEOUT_MS);

    expect(session.getScreenShareState()).toBe('none');
    expect(picker.tracks[0].stopped).toBe(true);
    expect(outcomes).toEqual(['timeout']);
    expect(sent().pop()).toEqual({ type: 'screen.stopped', shareId });

    channel.emit({ type: 'screen.accept', shareId });
    expect(session.getScreenShareState()).toBe('none');
    expect(screenSender().replaceTrack).not.toHaveBeenCalled();
  });

  it('Cancel stops the captured tracks and sends a screen.stopped the receiver understands', async () => {
    const { session, picker, channel, sent, request, screenSender, outcomes } = await sharer();
    const pending = session.startScreenShare();
    picker.pick();
    await pending;
    const { shareId } = request();

    session.cancelScreenShareRequest();

    expect(picker.tracks[0].stopped).toBe(true);
    expect(session.getScreenShareState()).toBe('none');
    expect(outcomes).toEqual(['cancelled']);
    expect(sent().pop()).toEqual({ type: 'screen.stopped', shareId });
    channel.emit({ type: 'screen.accept', shareId }); // crossed with the cancel: ignored
    expect(screenSender().replaceTrack).not.toHaveBeenCalled();
  });

  it('a hang-up while the picker is open releases the screen it returns', async () => {
    const { session, picker, request } = await sharer();
    const pending = session.startScreenShare();
    await session.hangup();
    picker.pick();
    await pending;
    expect(picker.tracks[0].stopped).toBe(true);
    expect(request()).toBeUndefined();
  });
});

describe('CallSession — screen share: the receiver never gets stuck on an old request', () => {
  async function receiver() {
    const requests: string[] = [];
    const expired: string[] = [];
    const session = new CallSession(makeDeps(makeApi()), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: {
        onScreenShareRequest: (id) => requests.push(id),
        onScreenShareRequestExpired: (id) => expired.push(id),
      },
    });
    await session.start();
    const channel = dataChannels[0];
    const sent = () => channel.sent.map((m) => JSON.parse(m));
    return { session, channel, sent, requests, expired };
  }

  it('a new screen.request replaces a stale pending one; only the new one can be answered', async () => {
    const { session, channel, sent, requests } = await receiver();
    channel.emit({ type: 'screen.request', shareId: 'old' });
    channel.emit({ type: 'screen.request', shareId: 'new' });
    expect(requests).toEqual(['old', 'new']);

    session.acceptScreenShare('old'); // a stale prompt: ignored
    expect(sent().filter((m) => m.type === 'screen.accept')).toEqual([]);
    session.acceptScreenShare('new');
    expect(sent().filter((m) => m.type === 'screen.accept')).toEqual([{ type: 'screen.accept', shareId: 'new' }]);
    expect(session.getScreenShareState()).toBe('receiving');
  });

  it('an expired request is dropped and a late answer to it is not sent', async () => {
    vi.useFakeTimers();
    const { session, channel, sent, expired } = await receiver();
    channel.emit({ type: 'screen.request', shareId: 's1' });
    vi.advanceTimersByTime(SCREEN_ACCEPT_TIMEOUT_MS - SCREEN_REQUEST_EXPIRY_MARGIN_MS);
    expect(expired).toEqual(['s1']);

    session.acceptScreenShare('s1');
    session.declineScreenShare('s1');
    expect(sent().filter((m) => m.type === 'screen.accept' || m.type === 'screen.decline')).toEqual([]);
    expect(session.getScreenShareState()).toBe('none');
  });

  it("the sharer's cancel (screen.stopped with the request id) drops the prompt", async () => {
    const { session, channel, sent, expired } = await receiver();
    channel.emit({ type: 'screen.request', shareId: 's1' });
    channel.emit({ type: 'screen.stopped', shareId: 's1' });
    expect(expired).toEqual(['s1']);
    session.acceptScreenShare('s1');
    expect(sent().filter((m) => m.type === 'screen.accept')).toEqual([]);
  });

  it('a decline never blocks the next request', async () => {
    const { session, channel, sent, requests } = await receiver();
    channel.emit({ type: 'screen.request', shareId: 's1' });
    session.declineScreenShare('s1');
    channel.emit({ type: 'screen.request', shareId: 's2' });
    expect(requests).toEqual(['s1', 's2']);
    session.acceptScreenShare('s2');
    expect(sent().filter((m) => m.type.startsWith('screen.')).map((m) => m.type)).toEqual(['screen.decline', 'screen.accept']);
  });
});

describe('CallSession — capabilities name the device (§11 `device`)', () => {
  it('advertises this device and reads the peer device; unknown values are ignored', async () => {
    const devices: string[] = [];
    const deps = makeDeps(makeApi());
    deps.deviceKind = 'computer';
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onPeerDevice: (d) => devices.push(d) },
    });
    await session.start();
    const channel = dataChannels[0];
    channel.onopen?.();
    await flush();
    const caps = channel.sent.map((m) => JSON.parse(m)).find((m) => m.type === 'capabilities');
    expect(caps).toMatchObject({ type: 'capabilities', v: 1, canReceiveScreen: true, device: 'computer' });

    channel.emit({ type: 'capabilities', v: 1, device: 'toaster' });
    expect(session.getPeerDevice()).toBeNull();
    channel.emit({ type: 'capabilities', v: 1, canSendScreen: false, device: 'phone', somethingNew: 1 });
    expect(session.getPeerDevice()).toBe('phone');
    expect(devices).toEqual(['phone']);
  });

  it('omits the field when the device kind is not known (older shape, still valid)', async () => {
    const session = new CallSession(makeDeps(makeApi()), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
    });
    await session.start();
    const channel = dataChannels[0];
    channel.onopen?.();
    await flush();
    const caps = channel.sent.map((m) => JSON.parse(m)).find((m) => m.type === 'capabilities');
    expect(caps).not.toHaveProperty('device');
  });
});

describe('CallSession — choosing a camera (§8)', () => {
  it('switches the camera sender with replaceTrack, keeps camera-off, and releases the old camera', async () => {
    const api = makeApi();
    const deps = makeDeps(api);
    const locals: MediaStream[] = [];
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'VIDEO',
      handlers: { onLocalStream: (s) => locals.push(s) },
    });
    await session.start();
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    const cameraTx = pc.transceivers[0];
    const oldTrack = locals[0].getVideoTracks()[0] as unknown as FakeTrack;
    session.toggleCamera(); // camera off before switching

    await session.selectCamera('back-cam');

    expect(deps.getUserMedia).toHaveBeenLastCalledWith({ audio: false, video: { deviceId: { exact: 'back-cam' } } });
    const newTrack = cameraTx.sender.replaceTrack.mock.calls[0][0] as FakeTrack;
    expect(newTrack).not.toBe(oldTrack);
    expect(newTrack.enabled).toBe(false);
    expect(oldTrack.stopped).toBe(true);
    expect(session.getSelectedCameraId()).toBe('back-cam');
    // The UI got a new local stream with the new camera and the same microphone.
    const latest = locals[locals.length - 1];
    expect(latest).not.toBe(locals[0]);
    expect(latest.getVideoTracks()).toEqual([newTrack]);
    expect(latest.getAudioTracks()).toEqual(locals[0].getAudioTracks());
    // No renegotiation: no new offer was relayed.
    expect(api.relayCallSignal).not.toHaveBeenCalled();
  });
});

// ── Long calls, reloads, cross-platform control frames and outages ─────────────────────────────────

/** getIceServers that hands out a new TURN username on every call, so a refresh is visible. */
function rotatingIceApi() {
  let n = 0;
  const getIceServers = vi.fn(async () => {
    n += 1;
    return {
      iceServers: [{ urls: ['turns:turn.example:443'], username: `user-${n}`, credential: `cred-${n}` }],
      ttlSeconds: 300,
      iceTransportPolicy: 'relay',
    } as IceServerConfig;
  });
  return makeApi({ getIceServers });
}

const relayedTypes = (api: CallSessionApi) =>
  (api.relayCallSignal as ReturnType<typeof vi.fn>).mock.calls.map((c) => {
    const ciphertext = (c[0] as { ciphertext: string }).ciphertext;
    return JSON.parse(ciphertext.slice(ciphertext.indexOf('|') + 2)).t as string;
  });

const usernameOf = (config: RTCConfiguration) => (config.iceServers?.[0] as RTCIceServer | undefined)?.username;

async function acceptedCallee(api: CallSessionApi, deps: Partial<CallSessionDeps> = {}) {
  const { session } = calleeWithOffer(rawOffer({ callId: 'call1' }), api);
  Object.assign((session as unknown as { deps: CallSessionDeps }).deps, deps);
  await session.accept();
  const pc = (session as unknown as { pc: FakePeerConnection }).pc;
  return { session, pc };
}

describe('CallSession — the callee keeps its TURN credentials fresh (§8.1 "Both sides")', () => {
  it('refreshes the ICE servers every 4 minutes without sending a restart offer', async () => {
    vi.useFakeTimers();
    const api = rotatingIceApi();
    const { pc } = await acceptedCallee(api);
    expect(api.getIceServers).toHaveBeenCalledTimes(1);
    expect(usernameOf(pc.configured)).toBe('user-1');
    pc.configured = { ...pc.configured, bundlePolicy: 'max-bundle' };

    await vi.advanceTimersByTimeAsync(ICE_REFRESH_INTERVAL_MS);

    expect(api.getIceServers).toHaveBeenCalledTimes(2);
    expect(usernameOf(pc.configured)).toBe('user-2');
    expect(pc.configured.iceTransportPolicy).toBe('relay');
    // The rest of the live configuration is kept (setConfiguration must not reset it).
    expect(pc.configured.bundlePolicy).toBe('max-bundle');
    // Only the caller sends restart offers.
    expect(relayedTypes(api)).not.toContain('restart-offer');
  });

  it('refreshes on a network change, again without an offer', async () => {
    const api = rotatingIceApi();
    let fireNetworkChange: () => void = () => undefined;
    const unsubscribe = vi.fn();
    const { session, pc } = await acceptedCallee(api, {
      onNetworkChange: (listener) => {
        fireNetworkChange = listener;
        return unsubscribe;
      },
    });

    fireNetworkChange();
    await flush();

    expect(api.getIceServers).toHaveBeenCalledTimes(2);
    expect(usernameOf(pc.configured)).toBe('user-2');
    expect(relayedTypes(api)).not.toContain('restart-offer');

    await session.hangup();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('fetches fresh credentials before answering a restart offer when its own are over 4 minutes old', async () => {
    let clock = 1_000_000;
    const api = rotatingIceApi();
    const { session, pc } = await acceptedCallee(api, { now: () => clock });
    const order: string[] = [];
    const srd = pc.setRemoteDescription.bind(pc);
    pc.setRemoteDescription = async (desc) => {
      order.push(`srd:${usernameOf(pc.configured)}`);
      return srd(desc);
    };

    clock += ICE_REFRESH_INTERVAL_MS + 1_000;
    await session.handleEvent({
      kind: 'SIGNAL',
      callId: 'call1',
      matchId: 'match1',
      userId: 'callee',
      toDeviceId: 'self-dev',
      ciphertext: frameCallSignal({ t: 'restart-offer', callId: 'call1', sdp: OFFER_SDP }),
      at: 3000,
    } as CallEvent);

    expect(api.getIceServers).toHaveBeenCalledTimes(2);
    // The offer was applied (and the answer gathered) with the NEW credentials.
    expect(order).toEqual(['srd:user-2']);
    expect(relayedTypes(api)).toContain('restart-answer');
  });

  it('answers a restart offer with its current credentials when they are still fresh', async () => {
    let clock = 1_000_000;
    const api = rotatingIceApi();
    const { session } = await acceptedCallee(api, { now: () => clock });

    clock += 60_000;
    await session.handleEvent({
      kind: 'SIGNAL',
      callId: 'call1',
      matchId: 'match1',
      userId: 'callee',
      toDeviceId: 'self-dev',
      ciphertext: frameCallSignal({ t: 'restart-offer', callId: 'call1', sdp: OFFER_SDP }),
      at: 3000,
    } as CallEvent);

    expect(api.getIceServers).toHaveBeenCalledTimes(1);
    expect(relayedTypes(api)).toContain('restart-answer');
  });
});

describe('CallSession — the caller restarts ICE on a network change', () => {
  async function caller(api: CallSessionApi) {
    let fireNetworkChange: () => void = () => undefined;
    const deps = makeDeps(api);
    deps.onNetworkChange = (listener) => {
      fireNetworkChange = listener;
      return () => undefined;
    };
    const session = new CallSession(deps, {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
    });
    await session.start();
    return { session, fire: () => fireNetworkChange() };
  }

  it('sends a restart offer with fresh credentials once the call is answered', async () => {
    const api = rotatingIceApi();
    const { session, fire } = await caller(api);
    await session.handleEvent({
      kind: 'ACCEPTED',
      callId: 'call1',
      matchId: 'match1',
      userId: 'caller',
      fromDeviceId: 'callee-dev',
      ciphertext: frameCallSignal({ t: 'answer', callId: 'call1', sdp: ANSWER_SDP }),
      at: 2000,
    } as CallEvent);

    fire();
    await flush();

    expect(api.getIceServers).toHaveBeenCalledTimes(2);
    expect(relayedTypes(api)).toContain('restart-offer');
  });

  it('only refreshes credentials while still ringing (no restart of an unanswered offer)', async () => {
    const api = rotatingIceApi();
    const { fire } = await caller(api);

    fire();
    await flush();

    expect(api.getIceServers).toHaveBeenCalledTimes(2);
    expect(relayedTypes(api)).not.toContain('restart-offer');
  });
});

describe('CallSession — binary control frames (older iOS builds)', () => {
  const encode = (message: unknown) => new TextEncoder().encode(JSON.stringify(message));

  it('reads a control message sent as an ArrayBuffer', async () => {
    const requests: string[] = [];
    const { session } = calleeWithOffer(rawOffer({}), makeApi(), 'AUDIO', {
      onScreenShareRequest: (id) => requests.push(id),
    });
    await session.accept();
    const channel = dataChannels[0];
    expect((channel as unknown as { binaryType?: string }).binaryType).toBe('arraybuffer');

    const bytes = encode({ type: 'screen.request', shareId: 'bin-1' });
    channel.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) });

    expect(requests).toEqual(['bin-1']);
  });

  it('reads a typed-array frame and a Blob frame, and forwards binary caption messages', async () => {
    const requests: string[] = [];
    const captions: unknown[] = [];
    const { session } = calleeWithOffer(rawOffer({}), makeApi(), 'AUDIO', {
      onScreenShareRequest: (id) => requests.push(id),
      onCaptionControlMessage: (m) => captions.push(m),
    });
    await session.accept();
    const channel = dataChannels[0];

    channel.onmessage?.({ data: encode({ type: 'screen.request', shareId: 'view-1' }) });
    channel.onmessage?.({ data: new Blob([encode({ type: 'caption.state', v: 1, enabled: true, lang: 'hi' })]) });
    await flush();

    expect(requests).toEqual(['view-1']);
    expect(captions).toEqual([{ type: 'caption.state', v: 1, enabled: true, lang: 'hi' }]);
  });

  it('ignores binary frames that are not JSON', async () => {
    const onError = vi.fn();
    const { session } = calleeWithOffer(rawOffer({}), makeApi(), 'AUDIO', { onError });
    await session.accept();

    dataChannels[0].onmessage?.({ data: new Uint8Array([0xff, 0xfe, 0x00]).buffer });

    expect(onError).not.toHaveBeenCalled();
  });
});

describe('CallSession — capabilities advertise translatePairs (§12.3)', () => {
  const sentCapabilities = (channel: FakeDataChannel) =>
    channel.sent.map((m) => JSON.parse(m)).filter((m) => m.type === 'capabilities');

  it('includes the on-device translate pairs in the opening capabilities message', async () => {
    const { session } = calleeWithOffer(rawOffer({}), makeApi());
    (session as unknown as { deps: CallSessionDeps }).deps.getTranslatePairs = async () => [
      { source: 'ta', target: 'en' },
      { source: 'en', target: 'ta' },
    ];
    await session.accept();
    const channel = dataChannels[0];

    channel.onopen?.();
    await flush();

    expect(sentCapabilities(channel)).toEqual([
      {
        type: 'capabilities',
        v: 1,
        canSendScreen: false,
        canReceiveScreen: true,
        translatePairs: [
          { source: 'ta', target: 'en' },
          { source: 'en', target: 'ta' },
        ],
      },
    ]);
  });

  it('sends an empty list when the probe fails, is absent, or is too slow', async () => {
    vi.useFakeTimers();
    const failing = calleeWithOffer(rawOffer({}), makeApi()).session;
    (failing as unknown as { deps: CallSessionDeps }).deps.getTranslatePairs = async () => {
      throw new Error('no translator');
    };
    await failing.accept();
    dataChannels[0].onopen?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(sentCapabilities(dataChannels[0])[0].translatePairs).toEqual([]);

    const plain = calleeWithOffer(rawOffer({}), makeApi()).session;
    await plain.accept();
    dataChannels[1].onopen?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(sentCapabilities(dataChannels[1])[0].translatePairs).toEqual([]);

    const slow = calleeWithOffer(rawOffer({}), makeApi()).session;
    (slow as unknown as { deps: CallSessionDeps }).deps.getTranslatePairs = () => new Promise(() => undefined);
    await slow.accept();
    dataChannels[2].onopen?.();
    await vi.advanceTimersByTimeAsync(CAPABILITIES_PROBE_TIMEOUT_MS - 1);
    expect(sentCapabilities(dataChannels[2])).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sentCapabilities(dataChannels[2])[0].translatePairs).toEqual([]);
  });
});

describe('CallSession — reconnecting while the connection is disconnected', () => {
  async function connectedCaller() {
    const api = makeApi();
    const reconnecting: boolean[] = [];
    const session = new CallSession(makeDeps(api), {
      role: 'caller',
      selfUserId: 'caller',
      peerId: 'callee',
      matchId: 'match1',
      media: 'AUDIO',
      handlers: { onReconnectingChange: (r) => reconnecting.push(r) },
    });
    await session.start();
    await session.handleEvent({
      kind: 'ACCEPTED',
      callId: 'call1',
      matchId: 'match1',
      userId: 'caller',
      fromDeviceId: 'callee-dev',
      ciphertext: frameCallSignal({ t: 'answer', callId: 'call1', sdp: ANSWER_SDP }),
      at: 2000,
    } as CallEvent);
    const pc = (session as unknown as { pc: FakePeerConnection }).pc;
    return { session, api, pc, reconnecting };
  }

  it('reports reconnecting on disconnected and clears it when connected again', async () => {
    const { session, pc, reconnecting } = await connectedCaller();
    pc.emitConnectionState('connected');
    expect(reconnecting).toEqual([]);

    pc.emitConnectionState('disconnected');
    expect(reconnecting).toEqual([true]);
    expect(session.isReconnecting()).toBe(true);
    expect(session.getState()).toBe('connected');

    pc.emitConnectionState('connected');
    expect(reconnecting).toEqual([true, false]);
    expect(session.isReconnecting()).toBe(false);
  });

  it('stays reconnecting on failed and still runs the ICE-restart recovery', async () => {
    const { api, pc, reconnecting } = await connectedCaller();
    pc.emitConnectionState('connected');

    pc.emitConnectionState('failed');
    await flush();

    expect(reconnecting).toEqual([true]);
    expect(relayedTypes(api)).toContain('restart-offer');
  });

  it('does not report reconnecting before media first connected', async () => {
    const { pc, reconnecting } = await connectedCaller();
    pc.emitConnectionState('disconnected');
    expect(reconnecting).toEqual([]);
  });
});

describe('applyScreenEncoding (§11.4 screen-share limits)', () => {
  function fakeSender(initial: RTCRtpSendParameters) {
    let current = initial;
    const setParameters = vi.fn(async (p: RTCRtpSendParameters) => {
      current = p;
    });
    return {
      sender: { getParameters: () => current, setParameters } as unknown as RTCRtpSender,
      setParameters,
      current: () => current as RTCRtpSendParameters & { degradationPreference?: string },
    };
  }

  it('keeps resolution and caps bitrate and frame rate on every encoding', async () => {
    const s = fakeSender({ encodings: [{}, { maxBitrate: 5_000_000 }] } as unknown as RTCRtpSendParameters);
    await applyScreenEncoding(s.sender);
    expect(s.setParameters).toHaveBeenCalledTimes(1);
    expect(s.current().degradationPreference).toBe('maintain-resolution');
    for (const e of s.current().encodings) {
      expect(e.maxBitrate).toBe(SCREEN_MAX_BITRATE_BPS);
      expect(e.maxFramerate).toBe(SCREEN_MAX_FRAMERATE);
    }
  });

  it('adds an encoding when the browser reports none', async () => {
    const s = fakeSender({ encodings: [] } as unknown as RTCRtpSendParameters);
    await applyScreenEncoding(s.sender);
    expect(s.current().encodings).toHaveLength(1);
    expect(s.current().encodings[0].maxBitrate).toBe(SCREEN_MAX_BITRATE_BPS);
  });

  it('never throws when the browser rejects the parameters or has no sender', async () => {
    const rejecting = {
      getParameters: () => ({ encodings: [{}] }),
      setParameters: vi.fn(async () => {
        throw new Error('InvalidModificationError');
      }),
    } as unknown as RTCRtpSender;
    await expect(applyScreenEncoding(rejecting)).resolves.toBeUndefined();
    await expect(applyScreenEncoding(null)).resolves.toBeUndefined();
    await expect(applyScreenEncoding({} as RTCRtpSender)).resolves.toBeUndefined();
  });
});
