import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PEER_VIDEO,
  DEFAULT_SELF_VIEW,
  GlobalCallController,
  SCREEN_SHARE_NOTICE_MS,
  type GlobalCallControllerDeps,
  type SessionFactoryParams,
} from '../lib/call-controller';
import { detectDeviceKind, peerDeviceLabel } from '../lib/call-device';
import type { Call, CallEvent } from '../api/calls';

/**
 * Tests for the ONE app-level call orchestrator (OneHookBackend/docs/voice-video-calls.md §10).
 *
 * The defining behaviour of the global controller (vs. the old per-conversation hook) is that an
 * INCOMING call rings on ANY screen — it is NEVER filtered by which conversation (if any) is open.
 * These run under Node with injected fakes; no DOM, WebRTC or AppSync is touched.
 */

/** Flush the async peer-resolution microtask(s) in presentIncoming. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A minimal stand-in for the WebRTC CallSession the controller drives. */
class FakeSession {
  readonly role: string;
  readonly matchId: string;
  readonly handlers: SessionFactoryParams['handlers'];
  callId: string | null;
  started = false;
  accepted: string | null = null;
  hungUp = false;
  constructor(params: SessionFactoryParams) {
    this.role = params.role;
    this.matchId = params.matchId;
    this.handlers = params.handlers;
    this.callId = params.callId ?? null;
  }
  async start(): Promise<void> {
    this.started = true;
  }
  async accept(media: string): Promise<void> {
    this.accepted = media;
  }
  async hangup(): Promise<void> {
    this.hungUp = true;
  }
  getCallId(): string | null {
    return this.callId;
  }
  async handleEvent(): Promise<void> {}
  toggleMute(): void {}
  toggleCamera(): void {}
  /** Records whether it was reached synchronously from the controller call (the user's click). */
  startScreenShare = vi.fn(() => Promise.resolve());
  cancelScreenShareRequest = vi.fn();
  selectCamera = vi.fn(async (_deviceId: string) => undefined);
  stopScreenShare(): void {}
  acceptScreenShare(): void {}
  declineScreenShare(): void {}
  sendCaptionControlMessage(): void {}
}

const incomingEvent = (overrides: Partial<CallEvent> = {}): CallEvent => ({
  userId: 'me',
  callId: 'call-1',
  matchId: 'match-1',
  kind: 'INCOMING',
  media: 'VIDEO',
  fromDeviceId: 'caller-device',
  at: 1,
  ...overrides,
});

function harness(overrides: Partial<GlobalCallControllerDeps> = {}) {
  let emit: (event: CallEvent) => void = () => {};
  const sessions: FakeSession[] = [];
  const declineCall = vi.fn(async () => ({ callId: 'call-1' }) as Call);
  const deps: GlobalCallControllerDeps = {
    currentUserId: 'me',
    subscribeToCallEvents: (_userId, onEvent) => {
      emit = onEvent;
      return () => {};
    },
    declineCall,
    makeSession: (params) => {
      const session = new FakeSession(params);
      sessions.push(session);
      // The controller only needs the subset above; cast through unknown for the test.
      return session as unknown as ReturnType<GlobalCallControllerDeps['makeSession']>;
    },
    resolvePeer: async () => ({ peerId: 'peer-user', peerName: 'Alex' }),
    friendlyError: (error) => String(error),
    ...overrides,
  };
  const controller = new GlobalCallController(deps);
  controller.start();
  return { controller, sessions, declineCall, emit: (e: CallEvent) => emit(e) };
}

describe('GlobalCallController — app-wide ringing (§10)', () => {
  it('presents an INCOMING call as a ring modal with NO conversation open', async () => {
    const { controller, emit } = harness();

    emit(incomingEvent());
    await flush();

    const snap = controller.getSnapshot();
    expect(snap.incoming).toMatchObject({
      callId: 'call-1',
      matchId: 'match-1',
      media: 'VIDEO',
      peerId: 'peer-user',
      peerName: 'Alex',
      callerDeviceId: 'caller-device',
    });
    // The modal is up but no call is active yet.
    expect(snap.active).toBe(false);
  });

  it('rings for ANY match — it is never filtered by an open conversation', async () => {
    const { controller, emit } = harness();

    // A call for a match the user is not currently "looking at" still rings.
    emit(incomingEvent({ callId: 'c-x', matchId: 'some-other-match' }));
    await flush();

    expect(controller.getSnapshot().incoming).toMatchObject({
      callId: 'c-x',
      matchId: 'some-other-match',
    });
  });

  it('accepting builds a CALLEE session for the incoming call and dismisses the modal', async () => {
    const { controller, sessions, emit } = harness();
    emit(incomingEvent());
    await flush();

    await controller.acceptIncoming('AUDIO');

    expect(sessions).toHaveLength(1);
    expect(sessions[0].role).toBe('callee');
    expect(sessions[0].matchId).toBe('match-1');
    expect(sessions[0].accepted).toBe('AUDIO');
    const snap = controller.getSnapshot();
    expect(snap.incoming).toBeNull();
    expect(snap.active).toBe(true);
  });

  it('declining calls declineCall and clears the modal', async () => {
    const { controller, declineCall, emit } = harness();
    emit(incomingEvent());
    await flush();

    await controller.declineIncoming();

    expect(declineCall).toHaveBeenCalledWith('call-1');
    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('suppresses a new INCOMING while a call is already active (backend returns BUSY)', async () => {
    const { controller, sessions, emit } = harness();

    await controller.startCall({ matchId: 'm9', peerId: 'p9', peerName: 'Sam', media: 'VIDEO' });
    expect(controller.getSnapshot().active).toBe(true);
    expect(sessions[0].role).toBe('caller');

    emit(incomingEvent({ callId: 'c-busy', matchId: 'm-busy' }));
    await flush();

    // No ring modal is shown over the live call, and no second session is created.
    expect(controller.getSnapshot().incoming).toBeNull();
    expect(sessions).toHaveLength(1);
  });

  it('starts an outbound call from a conversation through the controller', async () => {
    const { controller, sessions } = harness();

    await controller.startCall({ matchId: 'm-out', peerId: 'p-out', peerName: 'Sam', media: 'AUDIO' });

    expect(sessions).toHaveLength(1);
    expect(sessions[0].role).toBe('caller');
    expect(sessions[0].started).toBe(true);
    const snap = controller.getSnapshot();
    expect(snap.active).toBe(true);
    expect(snap.activeMatchId).toBe('m-out');
  });
});

describe('GlobalCallController — the ring stops when the call does', () => {
  const ended = (overrides: Partial<CallEvent> = {}) =>
    incomingEvent({ kind: 'ENDED', endReason: 'CANCELLED', ...overrides });

  it('dismisses the ring modal when the caller cancels', async () => {
    const { controller, emit } = harness();
    emit(incomingEvent());
    await flush();
    expect(controller.getSnapshot().incoming).not.toBeNull();

    emit(ended());

    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('dismisses the ring modal when another of our devices answered', async () => {
    const { controller, emit } = harness();
    emit(incomingEvent());
    await flush();

    emit(incomingEvent({ kind: 'ANSWERED_ELSEWHERE', fromDeviceId: 'my-other-device' }));

    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('never shows a ring for a call that ended while its peer was being resolved', async () => {
    let release: () => void = () => {};
    const { controller, emit } = harness({
      resolvePeer: () => new Promise((resolve) => (release = () => resolve({ peerId: 'p', peerName: 'Alex' }))),
    });
    emit(incomingEvent());
    emit(ended());
    release();
    await flush();

    expect(controller.getSnapshot().incoming).toBeNull();
  });

  it('keeps the ring for a different call ending', async () => {
    const { controller, emit } = harness();
    emit(incomingEvent());
    await flush();

    emit(ended({ callId: 'some-other-call' }));

    expect(controller.getSnapshot().incoming).toMatchObject({ callId: 'call-1' });
  });

  it('does not hand a caller that has no callId yet an event for another call', async () => {
    const handled: CallEvent[] = [];
    const { controller, sessions, emit } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'AUDIO' });
    (sessions[0] as unknown as { handleEvent: (e: CallEvent) => Promise<void> }).handleEvent = async (e) => {
      handled.push(e);
    };

    emit(ended({ callId: 'unrelated' }));

    expect(handled).toHaveLength(0);
  });
});

describe('GlobalCallController — call clock and screen-share prompt lifetime', () => {
  it('stamps connectedAt once, when the call first connects, and clears it when the call ends', async () => {
    let now = 1_000;
    const { controller, sessions } = harness({ now: () => now });
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    const { handlers } = sessions[0];

    handlers.onStateChange?.('ringing');
    expect(controller.getSnapshot().connectedAt).toBeNull();
    now = 5_000;
    handlers.onStateChange?.('connected');
    expect(controller.getSnapshot().connectedAt).toBe(5_000);
    // A reconnect (ICE restart) reports connected again; the clock keeps the first value.
    now = 9_000;
    handlers.onStateChange?.('connected');
    expect(controller.getSnapshot().connectedAt).toBe(5_000);

    handlers.onEnded?.('HANGUP');
    expect(controller.getSnapshot()).toMatchObject({ active: false, connectedAt: null });
  });

  it('drops the share prompt when the request expires, but not a newer one', async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    const { handlers } = sessions[0];

    handlers.onScreenShareRequest?.('share-1');
    handlers.onScreenShareRequest?.('share-2');
    handlers.onScreenShareRequestExpired?.('share-1');
    expect(controller.getSnapshot().screenRequest).toBe('share-2');

    handlers.onScreenShareRequestExpired?.('share-2');
    expect(controller.getSnapshot().screenRequest).toBeNull();
  });
});

describe('GlobalCallController — cold-start recovery with getActiveCall (§8.1)', () => {
  const liveCall = (overrides: Partial<Call> = {}): Call => ({
    callId: 'stale-1',
    matchId: 'match-1',
    callerId: 'me',
    calleeId: 'peer-user',
    callerDeviceId: 'this-device',
    media: 'AUDIO',
    status: 'CONNECTED',
    answeredByDeviceId: 'peer-device',
    createdAt: 1,
    durationMs: 0,
    ...overrides,
  });

  function recovery(call: Call | null, overrides: Partial<GlobalCallControllerDeps> = {}) {
    const getActiveCall = vi.fn(async () => call);
    const endCall = vi.fn(async (callId: string) => ({ ...liveCall(), callId, status: 'ENDED' }) as Call);
    const h = harness({
      getActiveCall,
      endCall,
      callDeviceId: async () => 'this-device',
      callLiveInAnotherTab: async () => false,
      ...overrides,
    });
    return { ...h, getActiveCall, endCall };
  }

  it('ends a call this device placed before the reload', async () => {
    const { controller, getActiveCall, endCall } = recovery(liveCall());
    await flush();

    expect(getActiveCall).toHaveBeenCalledOnce();
    expect(endCall).toHaveBeenCalledWith('stale-1', 'HANGUP');
    expect(controller.getSnapshot().historyNonce).toBe(1);
  });

  it('ends a call this device was ringing out on (the server makes it CANCELLED)', async () => {
    const { endCall } = recovery(liveCall({ status: 'RINGING', answeredByDeviceId: null }));
    await flush();

    expect(endCall).toHaveBeenCalledWith('stale-1', 'HANGUP');
  });

  it('ends a call this device answered before the reload', async () => {
    const { endCall } = recovery(
      liveCall({ callerId: 'peer-user', calleeId: 'me', callerDeviceId: 'peer-device', answeredByDeviceId: 'this-device' })
    );
    await flush();

    expect(endCall).toHaveBeenCalledWith('stale-1', 'HANGUP');
  });

  it('leaves a call owned by another of my devices alone', async () => {
    const asCaller = recovery(liveCall({ callerDeviceId: 'my-phone' }));
    const asCallee = recovery(
      liveCall({ callerId: 'peer-user', calleeId: 'me', callerDeviceId: 'peer-device', answeredByDeviceId: 'my-phone' })
    );
    await flush();

    expect(asCaller.endCall).not.toHaveBeenCalled();
    expect(asCallee.endCall).not.toHaveBeenCalled();
  });

  it('never ends a call ringing for me: it is shown as an incoming call', async () => {
    const { controller, endCall } = recovery(
      liveCall({ callerId: 'peer-user', calleeId: 'me', callerDeviceId: 'peer-device', status: 'RINGING', answeredByDeviceId: null, media: 'VIDEO' })
    );
    await flush();
    await flush();

    expect(endCall).not.toHaveBeenCalled();
    expect(controller.getSnapshot().incoming).toMatchObject({
      callId: 'stale-1',
      matchId: 'match-1',
      media: 'VIDEO',
      callerDeviceId: 'peer-device',
    });
  });

  it('leaves the call alone when another tab of this browser is running it', async () => {
    const { endCall } = recovery(liveCall(), { callLiveInAnotherTab: async () => true });
    await flush();

    expect(endCall).not.toHaveBeenCalled();
  });

  it('does not end a call once a session is live here', async () => {
    let resolveActive: (call: Call) => void = () => {};
    const { controller, endCall } = recovery(null, {
      getActiveCall: () => new Promise<Call | null>((resolve) => (resolveActive = resolve)),
    });
    await controller.startCall({ matchId: 'match-1', peerId: 'peer-user', peerName: 'Sam', media: 'AUDIO' });
    resolveActive(liveCall());
    await flush();

    expect(endCall).not.toHaveBeenCalled();
  });

  it('runs once per page load, even when the provider restarts the controller', async () => {
    const { controller, getActiveCall } = recovery(null);
    controller.stop();
    controller.start();
    await flush();

    expect(getActiveCall).toHaveBeenCalledOnce();
  });

  it('holds the cross-tab call lock while a session is live and releases it when the call ends', async () => {
    const release = vi.fn();
    const holdCallLock = vi.fn(() => release);
    const { controller, sessions } = recovery(null, { holdCallLock });
    await controller.startCall({ matchId: 'match-1', peerId: 'peer-user', peerName: 'Sam', media: 'AUDIO' });

    expect(holdCallLock).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    sessions[0].handlers.onEnded?.('HANGUP');
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('GlobalCallController — reconnecting', () => {
  it('mirrors the session reconnecting state and clears it when the call ends', async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    const { handlers } = sessions[0];
    expect(controller.getSnapshot().reconnecting).toBe(false);

    handlers.onReconnectingChange?.(true);
    expect(controller.getSnapshot().reconnecting).toBe(true);
    handlers.onReconnectingChange?.(false);
    expect(controller.getSnapshot().reconnecting).toBe(false);

    handlers.onReconnectingChange?.(true);
    handlers.onEnded?.('HANGUP');
    expect(controller.getSnapshot().reconnecting).toBe(false);
  });
});

describe('GlobalCallController — screen share from the click', () => {
  it('reaches the session (and so getDisplayMedia) synchronously, before any await', async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    const pending = controller.startScreenShare();
    expect(sessions[0].startScreenShare).toHaveBeenCalledOnce(); // no microtask has run yet
    await pending;
  });

  it('shows "declined" / "didn\'t answer" for a few seconds, and clears it on the next request', async () => {
    vi.useFakeTimers();
    try {
      const { controller, sessions } = harness();
      await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
      const { handlers } = sessions[0];

      handlers.onScreenShareOutcome?.('declined');
      expect(controller.getSnapshot().screenShareNotice).toBe('declined');
      vi.advanceTimersByTime(SCREEN_SHARE_NOTICE_MS);
      expect(controller.getSnapshot().screenShareNotice).toBeNull();

      handlers.onScreenShareOutcome?.('timeout');
      expect(controller.getSnapshot().screenShareNotice).toBe('timeout');
      void controller.startScreenShare(); // asking again right away is allowed
      expect(controller.getSnapshot().screenShareNotice).toBeNull();

      handlers.onScreenShareOutcome?.('declined');
      handlers.onScreenShareOutcome?.('accepted');
      expect(controller.getSnapshot().screenShareNotice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Cancel withdraws the request through the session', async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    controller.cancelScreenShare();
    expect(sessions[0].cancelScreenShareRequest).toHaveBeenCalledOnce();
  });

  it("keeps the peer's device from capabilities and forgets it when the call ends", async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    sessions[0].handlers.onPeerDevice?.('phone');
    expect(controller.getSnapshot().peerDevice).toBe('phone');
    sessions[0].handlers.onEnded?.('HANGUP');
    expect(controller.getSnapshot().peerDevice).toBeNull();
  });
});

describe('GlobalCallController — the other person\'s video (§5, one setting for both modes)', () => {
  it('is shown by default', () => {
    const { controller } = harness();
    expect(DEFAULT_PEER_VIDEO).toBe(true);
    expect(controller.getSnapshot().peerVideo).toBe(true);
  });

  it('is remembered for the rest of the call; the next call starts shown', async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    const notified = vi.fn();
    controller.subscribe(notified);
    controller.setPeerVideo(false);
    expect(controller.getSnapshot().peerVideo).toBe(false);
    expect(notified).toHaveBeenCalledTimes(1);
    controller.setPeerVideo(false); // no change: no update
    expect(notified).toHaveBeenCalledTimes(1);
    // Call progress and the self-view choices do not reset it.
    sessions[0].handlers.onStateChange?.('connected');
    controller.setSelfView('widget', true);
    expect(controller.getSnapshot().peerVideo).toBe(false);

    sessions[0].handlers.onEnded?.('HANGUP');
    expect(controller.getSnapshot().peerVideo).toBe(true);
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    expect(controller.getSnapshot().peerVideo).toBe(true);
  });
});

describe('GlobalCallController — self view (§6)', () => {
  it('defaults: shown on the full screen, hidden in the widget', () => {
    const { controller } = harness();
    expect(DEFAULT_SELF_VIEW).toEqual({ full: true, widget: false });
    expect(controller.getSnapshot().selfView).toEqual({ full: true, widget: false });
  });

  it('remembers each surface\'s choice for the rest of the call; the next call starts from the defaults', async () => {
    const { controller, sessions } = harness();
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    controller.setSelfView('full', false);
    controller.setSelfView('widget', true);
    expect(controller.getSnapshot().selfView).toEqual({ full: false, widget: true });
    // Minimizing / expanding is a view change only: nothing resets the choices mid-call.
    sessions[0].handlers.onStateChange?.('connected');
    expect(controller.getSnapshot().selfView).toEqual({ full: false, widget: true });

    sessions[0].handlers.onEnded?.('HANGUP');
    expect(controller.getSnapshot().selfView).toEqual({ full: true, widget: false });
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    expect(controller.getSnapshot().selfView).toEqual({ full: true, widget: false });
  });
});

describe('GlobalCallController — choosing a camera (§8)', () => {
  const cams = [
    { deviceId: 'front', label: 'FaceTime HD Camera' },
    { deviceId: 'usb', label: 'USB Camera' },
  ];

  function videoStream(deviceId: string): MediaStream {
    const track = { kind: 'video', getSettings: () => ({ deviceId }) };
    return { getVideoTracks: () => [track], getAudioTracks: () => [] } as unknown as MediaStream;
  }

  it('lists the cameras once the camera is open, and again when a camera is plugged in', async () => {
    let plug: () => void = () => undefined;
    const listCameras = vi.fn(async () => cams);
    const { controller, sessions } = harness({
      listCameras,
      onDeviceChange: (listener) => {
        plug = listener;
        return () => undefined;
      },
    });
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    sessions[0].handlers.onLocalStream?.(videoStream('front'));
    await flush();
    expect(controller.getSnapshot()).toMatchObject({ cameras: cams, cameraId: 'front' });
    plug();
    await flush();
    expect(listCameras).toHaveBeenCalledTimes(2);
  });

  it('switches through the session and keeps the choice for the call', async () => {
    const { controller, sessions } = harness({ listCameras: async () => cams });
    await controller.startCall({ matchId: 'm1', peerId: 'p1', peerName: 'Sam', media: 'VIDEO' });
    sessions[0].handlers.onLocalStream?.(videoStream('front'));
    await controller.selectCamera('usb');
    expect(sessions[0].selectCamera).toHaveBeenCalledWith('usb');
    expect(controller.getSnapshot().cameraId).toBe('usb');
    await controller.selectCamera('usb'); // already in use: nothing to do
    expect(sessions[0].selectCamera).toHaveBeenCalledOnce();
    sessions[0].handlers.onEnded?.('HANGUP');
    expect(controller.getSnapshot()).toMatchObject({ cameras: [], cameraId: null });
  });
});

describe('device kind for capabilities.device', () => {
  it('tells phones, tablets and computers apart', () => {
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })).toBe('phone');
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126 Mobile Safari/537.36' })).toBe('phone');
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X710) Chrome/126 Safari/537.36' })).toBe('tablet');
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)' })).toBe('tablet');
    // iPadOS Safari reports a Mac, but with a touch screen.
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15', maxTouchPoints: 5 })).toBe('tablet');
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126', maxTouchPoints: 0 })).toBe('computer');
    expect(detectDeviceKind({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126' })).toBe('computer');
    expect(detectDeviceKind(null)).toBe('computer');
  });

  it('names the peer device in the banners, falling back to "their device"', () => {
    expect(peerDeviceLabel('phone')).toBe('their phone');
    expect(peerDeviceLabel('tablet')).toBe('their tablet');
    expect(peerDeviceLabel('computer')).toBe('their computer');
    expect(peerDeviceLabel(null)).toBe('their device');
  });
});
