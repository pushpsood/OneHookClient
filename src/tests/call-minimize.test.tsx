// @vitest-environment jsdom
/**
 * Minimize the in-call screen and keep using the chat during the call, rendered in a DOM (jsdom +
 * Testing Library) through the REAL CallProvider and InCallScreen. Only the call orchestrator is
 * faked (a GlobalCallController stand-in whose snapshot the test drives), so no WebRTC / AppSync.
 *
 *   - Minimize is offered on the in-call screen once ringing / connected, never on the ring modal;
 *   - minimizing replaces the full-screen modal dialog with a floating widget (name, duration,
 *     live remote video or an initial, Mute / Expand / End) and expanding restores it;
 *   - the remote <audio> and the remote <video> are the SAME DOM nodes across minimize / expand;
 *   - Mute and End work from the widget and report call.mute / call.end;
 *   - the conversation underneath is fully usable while minimized (no aria-modal, inert or
 *     aria-hidden on it, typing / sending / picking a file all work);
 *   - a screen-share request while minimized is shown in the widget and can be answered there;
 *   - the widget goes away when the call ends and the next call starts full screen;
 *   - minimized = two SEPARATE windows at fixed corners: my camera top-right (below the header,
 *     hidden by default) and the other person's window bottom-left (with the controls), one side
 *     margin above the composer / tab bar; they cannot be dragged;
 *   - the call duration shows on the full screen too; the self-view toggles; the share banners;
 *   - every small window on the full screen moves freely and snaps to corners (only my own reports
 *     call.self_view_move); zoom uses the whole call area, pans clamped to it, and resets to fit;
 *   - during a screen share both camera windows are shown;
 *   - the other person's video toggle (call.peer_video) is ONE setting for both modes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import type { GlobalCallSnapshot } from '../lib/call-controller';

const fake = vi.hoisted(() => {
  type Listener = () => void;
  class FakeGlobalCallController {
    static last: FakeGlobalCallController | null = null;
    snapshot: Record<string, unknown>;
    listeners = new Set<Listener>();
    toggleMute = vi.fn();
    toggleCamera = vi.fn();
    hangup = vi.fn(async () => undefined);
    acceptScreenShare = vi.fn();
    declineScreenShare = vi.fn();
    startScreenShare = vi.fn(async () => undefined);
    stopScreenShare = vi.fn();
    cancelScreenShare = vi.fn();
    setSelfView = vi.fn();
    setPeerVideo = vi.fn();
    selectCamera = vi.fn(async () => undefined);
    enableCaptions = vi.fn(async () => undefined);
    disableCaptions = vi.fn();
    setCaptionLanguage = vi.fn(async () => undefined);
    acceptIncoming = vi.fn(async () => undefined);
    declineIncoming = vi.fn(async () => undefined);
    startCall = vi.fn(async () => undefined);
    clearError = vi.fn();
    clearEnded = vi.fn();
    constructor() {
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
        canSendScreen: false,
        lastEndReason: null,
        error: null,
        historyNonce: 0,
        captions: null,
        captionsSupported: false,
        connectedAt: null,
      };
      FakeGlobalCallController.last = this;
    }
    start() {}
    stop() {}
    getSnapshot() {
      return this.snapshot;
    }
    subscribe(listener: Listener) {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }
    /** Test helper: patch the snapshot like the real controller's set(). */
    emit(patch: Record<string, unknown>) {
      this.snapshot = { ...this.snapshot, ...patch };
      for (const l of this.listeners) l();
    }
  }
  return { FakeGlobalCallController };
});

vi.mock('../lib/call-controller', () => ({ GlobalCallController: fake.FakeGlobalCallController }));
vi.mock('../api/calls', () => ({ CallApi: {} }));
vi.mock('../api/profile', () => ({ ProfileApi: {} }));
vi.mock('../api/rest', () => ({ ChatSettingsApi: {} }));
vi.mock('../hooks/use-api', () => ({ refreshUserStateInStore: vi.fn() }));
vi.mock('../lib/chat-encryption', () => ({ ChatEncryptionManager: class {} }));
vi.mock('../lib/call-captions-web', () => ({
  createWebCaptionPorts: () => null,
  webCaptionsSupported: () => false,
}));
vi.mock('../lib/analytics/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/analytics/analytics')>()),
  trackUi: vi.fn(),
  trackScreenView: vi.fn(),
}));

import { CallProvider } from '../app/CallProvider';
import { ToastProvider } from '../components/common/Toast';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';
import { trackUi } from '../lib/analytics/analytics';
import { formatCallDuration } from '../components/call/MinimizedCallWidget';

// jsdom has no media pipeline: play() is a resolved no-op here (the component calls it on bind).
const play = vi.fn(() => Promise.resolve());
Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: play });

// jsdom has no PointerEvent; a MouseEvent subclass carries the coordinates and pointer id.
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  Object.defineProperty(window, 'PointerEvent', {
    configurable: true,
    value: PointerEventPolyfill,
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// ── Media fakes (jsdom has no WebRTC) ───────────────────────────────────────────────────────────

function liveVideoTrack() {
  return {
    kind: 'video',
    readyState: 'live',
    muted: false,
    enabled: true,
    getSettings: () => ({}),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

function fakeStream(opts: { video?: boolean } = {}): MediaStream {
  const audio = { kind: 'audio', enabled: true };
  const video = opts.video ? [liveVideoTrack()] : [];
  return {
    getVideoTracks: () => video,
    getAudioTracks: () => [audio],
    getTracks: () => [audio, ...video],
  } as unknown as MediaStream;
}

// ── A stand-in conversation: composer, Send and an attachment picker ──────────────────────────────

const sent: string[] = [];
const picked: string[] = [];

function FakeConversation() {
  const [text, setText] = useState('');
  return (
    <section aria-label="Conversation with Asha" data-testid="conversation">
      <input
        type="file"
        aria-label="Attach media"
        onChange={(e) => picked.push(...Array.from(e.target.files ?? [], (f: File) => f.name))}
      />
      <textarea aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} />
      <button
        type="button"
        onClick={() => {
          sent.push(text);
          setText('');
        }}
      >
        Send
      </button>
    </section>
  );
}

function renderApp() {
  sent.length = 0;
  picked.length = 0;
  render(
    <ToastProvider>
      <CallProvider currentUserId="me">
        <FakeConversation />
      </CallProvider>
    </ToastProvider>
  );
  const controller = fake.FakeGlobalCallController.last!;
  return { controller };
}

function connectVideoCall(
  controller: InstanceType<typeof fake.FakeGlobalCallController>,
  extra: Partial<GlobalCallSnapshot> = {}
) {
  act(() =>
    controller.emit({
      active: true,
      state: 'connected',
      media: 'VIDEO',
      activeMatchId: 'm1',
      peerName: 'Asha',
      localStream: fakeStream({ video: true }),
      remoteStream: fakeStream({ video: true }),
      connectedAt: Date.now() - 65_000,
      ...extra,
    })
  );
}

const fullScreen = () => screen.queryByRole('dialog', { name: /call with Asha/i });
const widget = () =>
  screen.queryByRole('region', { name: /ongoing (video|voice) call with Asha/i });
const remoteAudio = () => document.querySelector('audio');
const remoteVideo = () => screen.getByLabelText("Asha's video", { selector: 'video' });

function minimize() {
  fireEvent.click(screen.getByRole('button', { name: 'Minimize call' }));
}

describe('Minimize call — the control', () => {
  it('is offered on the in-call screen while ringing and once connected', () => {
    const { controller } = renderApp();
    act(() =>
      controller.emit({ active: true, state: 'ringing', media: 'AUDIO', peerName: 'Asha' })
    );
    const button = screen.getByRole('button', { name: 'Minimize call' });
    expect(button.getAttribute('title')).toMatch(/minimize call/i);
    expect(button.getAttribute('data-track-id')).toBe('call.minimize');
    expect(button.getAttribute('data-track-exempt')).toBeNull();

    act(() => controller.emit({ state: 'connected' }));
    expect(screen.getByRole('button', { name: 'Minimize call' })).toBeTruthy();
  });

  it('is not offered on the incoming-call ring modal, nor before the call has started', () => {
    const { controller } = renderApp();
    act(() =>
      controller.emit({
        incoming: { callId: 'c1', matchId: 'm1', media: 'VIDEO', peerId: 'p1', peerName: 'Asha' },
      })
    );
    expect(screen.getByRole('dialog', { name: 'Asha' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Minimize call' })).toBeNull();

    act(() =>
      controller.emit({
        incoming: null,
        active: true,
        state: 'idle',
        media: 'AUDIO',
        peerName: 'Asha',
      })
    );
    expect(screen.queryByRole('button', { name: 'Minimize call' })).toBeNull();
  });
});

describe('Minimize call — the floating widget', () => {
  it('replaces the full-screen call with the widget (name, duration, live remote video, controls)', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    expect(fullScreen()?.getAttribute('aria-modal')).toBe('true');

    minimize();

    expect(fullScreen()).toBeNull();
    expect(document.querySelector('[aria-modal]')).toBeNull();
    const w = widget()!;
    expect(w).toBeTruthy();
    expect(w.getAttribute('data-call-mode')).toBe('minimized');
    expect(w.className).not.toContain('inset-0');
    expect(within(w).getByTestId('call-widget-name').textContent).toBe('Asha');
    expect(within(w).getByTestId('call-widget-status').textContent).toBe('1:05');
    expect(within(w).getByLabelText("Asha's video", { selector: 'video' })).toBeTruthy();
    expect(within(w).queryByTestId('call-widget-avatar')).toBeNull();
    expect(within(w).getByRole('button', { name: 'Mute microphone' })).toBeTruthy();
    expect(within(w).getByRole('button', { name: 'Expand call' })).toBeTruthy();
    expect(within(w).getByRole('button', { name: 'Hang up' })).toBeTruthy();
    // The full-screen controls are gone (one Hang up, inside the widget).
    expect(screen.getAllByRole('button', { name: 'Hang up' })).toHaveLength(1);
    // Keyboard focus moved into the widget instead of falling back to <body>.
    expect(document.activeElement).toBe(within(w).getByRole('button', { name: 'Expand call' }));
  });

  it('ticks the duration while minimized', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(100_000);
    const { controller } = renderApp();
    connectVideoCall(controller, { connectedAt: 100_000 });
    minimize();
    expect(screen.getByTestId('call-widget-status').textContent).toBe('0:00');
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId('call-widget-status').textContent).toBe('0:03');
  });

  it('shows the initial for a voice call (or while no remote video is live)', () => {
    const { controller } = renderApp();
    act(() =>
      controller.emit({
        active: true,
        state: 'ringing',
        media: 'AUDIO',
        peerName: 'Asha',
        remoteStream: fakeStream(),
      })
    );
    minimize();
    const w = widget()!;
    expect(within(w).getByTestId('call-widget-avatar').textContent).toBe('A');
    expect(within(w).getByTestId('call-widget-status').textContent).toBe('Ringing…');
    expect(w.querySelector('video')).toBeNull();
  });

  it('keeps the SAME remote <audio> and <video> elements across minimize and expand', () => {
    const { controller } = renderApp();
    const remoteStream = fakeStream({ video: true });
    connectVideoCall(controller, { remoteStream });
    const audioBefore = remoteAudio();
    const videoBefore = remoteVideo();
    expect(audioBefore).toBeTruthy();
    expect((audioBefore as HTMLMediaElement & { srcObject: unknown }).srcObject).toBe(remoteStream);

    minimize();
    expect(remoteAudio()).toBe(audioBefore);
    expect(remoteVideo()).toBe(videoBefore);
    expect(widget()!.contains(videoBefore)).toBe(true);
    expect((audioBefore as HTMLMediaElement & { srcObject: unknown }).srcObject).toBe(remoteStream);

    fireEvent.click(screen.getByRole('button', { name: 'Expand call' }));
    expect(fullScreen()).toBeTruthy();
    expect(remoteAudio()).toBe(audioBefore);
    expect(remoteVideo()).toBe(videoBefore);
    expect(document.querySelectorAll('audio')).toHaveLength(1);
  });

  it('mutes / unmutes and hangs up from the widget, reporting call.mute and call.end', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();
    const w = widget()!;

    const mute = within(w).getByRole('button', { name: 'Mute microphone' });
    expect(uiInteractionFromTarget(mute)).toMatchObject({ elementId: 'call.mute', value: 'on' });
    fireEvent.click(mute);
    expect(controller.toggleMute).toHaveBeenCalledOnce();

    act(() => controller.emit({ muted: true }));
    const unmute = within(widget()!).getByRole('button', { name: 'Unmute microphone' });
    expect(unmute.getAttribute('aria-pressed')).toBe('true');
    expect(uiInteractionFromTarget(unmute)).toMatchObject({ elementId: 'call.mute', value: 'off' });

    const end = within(widget()!).getByRole('button', { name: 'Hang up' });
    expect(uiInteractionFromTarget(end)).toMatchObject({ elementId: 'call.end' });
    fireEvent.click(end);
    expect(controller.hangup).toHaveBeenCalledOnce();
  });

  it('Expand, or a tap on the widget body, restores the full-screen call', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);

    minimize();
    const expand = within(widget()!).getByRole('button', { name: 'Expand call' });
    expect(expand.getAttribute('data-track-id')).toBe('call.expand');
    expect(expand.getAttribute('data-track-value')).toBe('button');
    expect(screen.getByTestId('call-widget-body').getAttribute('data-track-value')).toBe('widget');
    fireEvent.click(expand);
    expect(widget()).toBeNull();
    expect(fullScreen()?.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Minimize call' }));

    minimize();
    fireEvent.click(screen.getByRole('button', { name: /return to video call with Asha/i }));
    expect(widget()).toBeNull();
    expect(fullScreen()).toBeTruthy();
  });

  it('leaves the conversation fully usable while minimized', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);

    // Full screen: the call is a modal dialog over the app.
    expect(fullScreen()?.getAttribute('aria-modal')).toBe('true');

    minimize();

    const conversation = screen.getByTestId('conversation');
    const composer = screen.getByRole('textbox', { name: 'Message' });
    // Nothing marks the app as inert / hidden, and no modal dialog remains.
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    expect(document.querySelector('[inert]')).toBeNull();
    expect(conversation.closest('[aria-hidden="true"]')).toBeNull();
    expect(widget()!.contains(conversation)).toBe(false);
    // Reachable by role (a modal / aria-hidden ancestor would hide it from the accessibility tree).
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();

    composer.focus();
    expect(document.activeElement).toBe(composer);
    fireEvent.change(composer, { target: { value: 'hi while we talk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(sent).toEqual(['hi while we talk']);

    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    fireEvent.change(screen.getByLabelText('Attach media'), { target: { files: [file] } });
    expect(picked).toEqual(['photo.jpg']);

    // Typing in the chat is not call activity and does not disturb the call.
    expect(controller.toggleMute).not.toHaveBeenCalled();
    expect(controller.hangup).not.toHaveBeenCalled();
    expect(widget()).toBeTruthy();
  });

  it('surfaces a screen-share request in the widget; Accept opens the call to view it', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();

    act(() => controller.emit({ screenRequest: 'share-1' }));
    const prompt = within(widget()!).getByRole('dialog', { name: 'Screen share request' });
    expect(prompt.textContent).toContain('Asha wants to share their screen');
    expect(prompt.textContent).toContain("You'll see their screen; they can stop any time.");
    const accept = within(prompt).getByRole('button', { name: 'Accept' });
    expect(uiInteractionFromTarget(accept)).toMatchObject({
      elementId: 'call.screen_share_respond',
      value: 'accept',
    });

    fireEvent.click(accept);
    expect(controller.acceptScreenShare).toHaveBeenCalledOnce();
    expect(widget()).toBeNull();
    expect(fullScreen()).toBeTruthy();
  });

  it('can decline a screen-share request from the widget and stay minimized', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();

    act(() => controller.emit({ screenRequest: 'share-1' }));
    fireEvent.click(within(widget()!).getByRole('button', { name: 'Decline' }));
    expect(controller.declineScreenShare).toHaveBeenCalledOnce();
    act(() => controller.emit({ screenRequest: null }));
    expect(widget()).toBeTruthy();
    expect(within(widget()!).queryByRole('dialog', { name: 'Screen share request' })).toBeNull();
  });

  it('disappears when the call ends; the next call starts full screen', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();
    expect(widget()).toBeTruthy();

    act(() =>
      controller.emit({
        active: false,
        state: 'idle',
        localStream: null,
        remoteStream: null,
        connectedAt: null,
      })
    );
    expect(widget()).toBeNull();
    expect(fullScreen()).toBeNull();
    expect(document.querySelector('audio')).toBeNull();

    connectVideoCall(controller);
    expect(fullScreen()).toBeTruthy();
    expect(widget()).toBeNull();
  });
});

// ── Minimized: two separate windows at fixed corners (§3) ─────────────────────────────────────────

/** A stand-in chat with a composer the windows must stay above (its top edge is stubbed). */
function renderWithComposer(composerTop: { value: number }) {
  render(
    <ToastProvider>
      <CallProvider currentUserId="me">
        <FakeConversation />
        <div data-testid="composer" data-call-widget-floor="">
          composer
        </div>
      </CallProvider>
    </ToastProvider>
  );
  const composer = screen.getByTestId('composer');
  composer.getBoundingClientRect = () =>
    ({ left: 0, top: composerTop.value, right: 1024, bottom: 768, width: 1024, height: 768 - composerTop.value, x: 0, y: composerTop.value }) as DOMRect;
  return { controller: fake.FakeGlobalCallController.last! };
}

/** Give the call surface a size (jsdom has no layout): 240 x 200 once it is the minimized window. */
function sizeWidget(width = 240, height = 200) {
  const root = screen.getByTestId('call-surface');
  Object.defineProperty(root, 'offsetWidth', { configurable: true, get: () => (root.dataset.callMode === 'minimized' ? width : 1024) });
  Object.defineProperty(root, 'offsetHeight', { configurable: true, get: () => (root.dataset.callMode === 'minimized' ? height : 768) });
}

const translate = (el: HTMLElement) => {
  const m = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px, 0\)/.exec(el.style.transform);
  expect(m).toBeTruthy();
  return { x: Number(m![1]), y: Number(m![2]) };
};

describe('Minimized — two separate windows at fixed corners', () => {
  // jsdom viewport: 1024 x 768. The other person's window 240 x 200, margin 12, composer top at 600.
  it("the other person's window sits bottom-left, one side margin above the composer; mine is hidden by default", () => {
    const top = { value: 600 };
    const { controller } = renderWithComposer(top);
    connectVideoCall(controller);
    sizeWidget();
    minimize();
    const w = widget()!;
    expect(w.style.transform).toBe('translate3d(12px, 388px, 0)');
    const p = translate(w);
    expect(p.x).toBe(12); // side gap
    expect(top.value - (p.y + 200)).toBe(12); // bottom gap = side gap
    // Own video hidden in minimized mode by default: only the other person's window is shown.
    expect(screen.queryByTestId('call-widget-self')).toBeNull();
    expect(within(w).getByLabelText("Asha's video", { selector: 'video' })).toBeTruthy();
  });

  it('my own camera, when shown, is a SEPARATE window at the top-right below the header', () => {
    const { controller } = renderWithComposer({ value: 600 });
    connectVideoCall(controller, { selfView: { full: true, widget: true } });
    sizeWidget();
    minimize();
    const self = screen.getByTestId('call-widget-self');
    const w = widget()!;
    // Not inside (or stacked in) the other person's window.
    expect(w.contains(self)).toBe(false);
    expect(self.contains(w)).toBe(false);
    expect(within(self).getByLabelText('Your video', { selector: 'video' })).toBeTruthy();
    // Portrait 80 x 120 until its shape is known: 12 px from the right edge, below the header.
    expect(self.style.width).toBe('80px');
    expect(self.style.height).toBe('120px');
    expect(self.style.transform).toBe('translate3d(932px, 120px, 0)');
    expect(1024 - (translate(self).x + 80)).toBe(12);
    // The other person's window is still bottom-left.
    expect(w.style.transform).toBe('translate3d(12px, 388px, 0)');
  });

  it('the windows stay put: a drag on the other person\'s window does not move it; a tap expands', () => {
    vi.mocked(trackUi).mockClear();
    const { controller } = renderWithComposer({ value: 600 });
    connectVideoCall(controller);
    sizeWidget();
    minimize();
    const body = within(widget()!).getByTestId('call-widget-body');
    fireEvent.pointerDown(body, { pointerId: 1, clientX: 100, clientY: 450, button: 0, pointerType: 'mouse' });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 100 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 100 });
    expect(widget()!.style.transform).toBe('translate3d(12px, 388px, 0)');
    expect(uiInteractionFromTarget(body)).toMatchObject({ elementId: 'call.expand', value: 'widget' });
    fireEvent.click(body);
    expect(widget()).toBeNull();
    expect(fullScreen()).toBeTruthy();
  });

  it('the minimized controls live with the other person\'s window', () => {
    const { controller } = renderWithComposer({ value: 600 });
    connectVideoCall(controller, { selfView: { full: true, widget: true } });
    minimize();
    const controls = within(widget()!).getByTestId('call-widget-controls');
    for (const name of ['Mute microphone', 'Hide my video', "Hide Asha's video", 'Expand call', 'Hang up']) {
      expect(within(controls).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(screen.getByTestId('call-widget-self')).queryAllByRole('button')).toHaveLength(0);
  });

  it('keeps the bottom gap when the composer grows', async () => {
    const top = { value: 600 };
    const { controller } = renderWithComposer(top);
    connectVideoCall(controller);
    sizeWidget();
    minimize();
    const bottomGap = () => top.value - (translate(widget()!).y + 200);
    expect(bottomGap()).toBe(12);

    // The composer grows (keyboard, several lines): the window moves up to keep the gap.
    top.value = 480;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(bottomGap()).toBe(12);
    expect(translate(widget()!).x).toBe(12);
  });

  it('without a composer / tab bar it keeps the same gap above the bottom of the screen', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    sizeWidget();
    minimize();
    expect(widget()!.style.transform).toBe('translate3d(12px, 556px, 0)'); // 768 - 12 - 200
  });
});

describe('Call duration', () => {
  it('shows m:ss on the full call screen once connected (video and voice)', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(200_000);
    const { controller } = renderApp();
    connectVideoCall(controller, { connectedAt: 200_000 - 65_000 });
    expect(screen.getByTestId('call-duration').textContent).toBe('1:05');
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByTestId('call-duration').textContent).toBe('1:07');

    act(() => controller.emit({ active: false, state: 'idle', connectedAt: null }));
    act(() =>
      controller.emit({ active: true, state: 'connected', media: 'AUDIO', peerName: 'Asha', remoteStream: fakeStream(), connectedAt: 200_000 + 2_000 - 3_725_000 })
    );
    expect(screen.getByTestId('call-status').textContent).toBe('1:02:05');
  });

  it('shows the call state, not a clock, before the call connects', () => {
    const { controller } = renderApp();
    act(() => controller.emit({ active: true, state: 'ringing', media: 'AUDIO', peerName: 'Asha' }));
    expect(screen.getByTestId('call-status').textContent).toBe('Ringing…');
    expect(screen.queryByTestId('call-duration')).toBeNull();
  });
});

describe('Self view (my own video)', () => {
  it('full screen: shown by default; the toggle reports call.self_view and hides it', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    expect(screen.getByTestId('call-pip').getAttribute('data-pip-feed')).toBe('self');
    const hide = screen.getByRole('button', { name: 'Hide my video' });
    expect(uiInteractionFromTarget(hide)).toMatchObject({ elementId: 'call.self_view', value: 'off' });
    fireEvent.click(hide);
    expect(controller.setSelfView).toHaveBeenCalledWith('full', false);

    act(() => controller.emit({ selfView: { full: false, widget: false } }));
    expect(screen.queryByTestId('call-pip')).toBeNull();
    const show = screen.getByRole('button', { name: 'Show my video' });
    expect(uiInteractionFromTarget(show)).toMatchObject({ elementId: 'call.self_view', value: 'on' });
  });

  it('minimized: hidden by default; the toggle reports call.widget_self_view and shows its window', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();
    expect(screen.queryByTestId('call-widget-self')).toBeNull();
    const show = within(widget()!).getByRole('button', { name: 'Show my video' });
    expect(uiInteractionFromTarget(show)).toMatchObject({ elementId: 'call.widget_self_view', value: 'on' });
    fireEvent.click(show);
    expect(controller.setSelfView).toHaveBeenCalledWith('widget', true);

    act(() => controller.emit({ selfView: { full: true, widget: true } }));
    expect(screen.getByTestId('call-widget-self')).toBeTruthy();
    expect(within(widget()!).getByRole('button', { name: 'Hide my video' })).toBeTruthy();
  });
});

describe('Choosing a camera', () => {
  const cameras = [
    { deviceId: 'cam-a', label: 'FaceTime HD Camera' },
    { deviceId: 'cam-b', label: '' },
  ];

  it('offers a menu only with more than one camera; reports the position, never the name', () => {
    vi.mocked(trackUi).mockClear();
    const { controller } = renderApp();
    connectVideoCall(controller, { cameras: cameras.slice(0, 1), cameraId: 'cam-a' });
    expect(screen.queryByTestId('call-camera-select')).toBeNull();

    act(() => controller.emit({ cameras }));
    const select = screen.getByTestId('call-camera-select') as HTMLSelectElement;
    expect(select.value).toBe('cam-a');
    expect([...select.options].map((o) => o.textContent)).toEqual(['FaceTime HD Camera', 'Camera 2']);
    fireEvent.change(select, { target: { value: 'cam-b' } });
    expect(trackUi).toHaveBeenCalledWith('call.camera_select', { index: 1 });
    expect(controller.selectCamera).toHaveBeenCalledWith('cam-b');
  });
});

describe('Screen share — banners and the receiver prompt', () => {
  it('Share opens the picker through the controller inside the click', () => {
    const { controller } = renderApp();
    connectVideoCall(controller, { canSendScreen: true });
    fireEvent.click(screen.getByRole('button', { name: 'Share your screen' }));
    expect(controller.startScreenShare).toHaveBeenCalledOnce();
  });

  it('while waiting: names the device, offers Cancel (call.screen_share_cancel)', () => {
    const { controller } = renderApp();
    connectVideoCall(controller, { canSendScreen: true, screenShareState: 'requesting', peerDevice: 'phone' });
    const banner = screen.getByTestId('call-share-banner');
    expect(banner.textContent).toContain('Waiting for Asha to accept on their phone…');
    const cancel = within(banner).getByRole('button', { name: 'Cancel' });
    expect(uiInteractionFromTarget(cancel)).toMatchObject({ elementId: 'call.screen_share_cancel' });
    fireEvent.click(cancel);
    expect(controller.cancelScreenShare).toHaveBeenCalledOnce();

    act(() => controller.emit({ peerDevice: null }));
    expect(screen.getByTestId('call-share-banner').textContent).toContain('on their device…');
  });

  it('after the answer: declined / did not answer / sharing', () => {
    const { controller } = renderApp();
    connectVideoCall(controller, { canSendScreen: true, screenShareNotice: 'declined' });
    expect(screen.getByTestId('call-share-banner').textContent).toBe('Asha declined. You can ask again.');
    act(() => controller.emit({ screenShareNotice: 'timeout' }));
    expect(screen.getByTestId('call-share-banner').textContent).toBe("Asha didn't answer. You can ask again.");
    act(() => controller.emit({ screenShareNotice: null, screenShareState: 'sending' }));
    expect(screen.getByTestId('call-share-banner').textContent).toBe('Sharing your screen with Asha');
  });

  it('receiver: says who and what accepting does', () => {
    const { controller } = renderApp();
    connectVideoCall(controller, { screenRequest: 'share-1' });
    const prompt = screen.getByTestId('call-share-request');
    expect(prompt.textContent).toContain('Asha wants to share their screen');
    expect(prompt.textContent).toContain("You'll see their screen; they can stop any time.");
  });
});

describe('The small window and zoom on the full call screen', () => {
  /** jsdom has no layout: give the call surface and stage a desktop size. */
  function desktopLayout() {
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
    const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
    const sized = (el: HTMLElement) => el.dataset.testid === 'call-surface' || el.dataset.testid === 'call-stage';
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return sized(this) ? 1024 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return sized(this) ? 768 : 0;
      },
    });
    return () => {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', width);
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', height);
    };
  }

  function dragPip(from: { x: number; y: number }, to: { x: number; y: number }) {
    const pip = screen.getByTestId('call-pip');
    fireEvent.pointerDown(pip, { pointerId: 2, clientX: from.x, clientY: from.y, button: 0, pointerType: 'mouse' });
    fireEvent.pointerMove(pip, { pointerId: 2, clientX: to.x, clientY: to.y });
    fireEvent.pointerUp(pip, { pointerId: 2, clientX: to.x, clientY: to.y });
  }

  it('can be dropped anywhere, snaps near a corner, and reports the nearest corner', () => {
    const restore = desktopLayout();
    try {
      vi.mocked(trackUi).mockClear();
      const { controller } = renderApp();
      connectVideoCall(controller);
      const pip = screen.getByTestId('call-pip');
      // Desktop: 120 x 180 (portrait until the camera's shape is known), top-trailing.
      expect(pip.style.width).toBe('120px');
      expect(pip.style.transform).toBe('translate3d(892px, 12px, 0)');

      dragPip({ x: 900, y: 50 }, { x: 500, y: 250 }); // to (492, 212)
      expect(pip.style.transform).toBe('translate3d(492px, 212px, 0)');
      expect(pip.getAttribute('data-pip-corner')).toBe('free');
      expect(trackUi).toHaveBeenCalledWith('call.self_view_move', { value: 'top_right' });

      dragPip({ x: 500, y: 250 }, { x: 500 - 492 + 40, y: 250 - 212 + 550 }); // to (40, 550)
      expect(pip.style.transform).toBe('translate3d(12px, 576px, 0)');
      expect(pip.getAttribute('data-pip-corner')).toBe('bottom-leading');
      expect(trackUi).toHaveBeenLastCalledWith('call.self_view_move', { value: 'bottom_left' });
    } finally {
      restore();
    }
  });

  it('zooms with ctrl+wheel and +/-, reports it once the gesture ends, and a double-tap fits again', async () => {
    const restore = desktopLayout();
    try {
      vi.mocked(trackUi).mockClear();
      const { controller } = renderApp();
      connectVideoCall(controller);
      const stage = screen.getByTestId('call-stage');
      const mainWindow = () => screen.getByTestId('call-main-window');
      expect(mainWindow().getAttribute('data-zoom')).toBe('1.00');

      await act(async () => {
        fireEvent.wheel(stage, { ctrlKey: true, deltaY: -50, clientX: 512, clientY: 384 });
        await new Promise((r) => setTimeout(r, 300));
      });
      expect(Number(mainWindow().getAttribute('data-zoom'))).toBeCloseTo(Math.exp(0.5), 2);
      expect(trackUi).toHaveBeenCalledWith('call.video_zoom', { value: 'zoomed' });

      // Never past 4x.
      act(() => {
        for (let i = 0; i < 10; i++) fireEvent.keyDown(window, { key: '+' });
      });
      expect(mainWindow().getAttribute('data-zoom')).toBe('4.00');

      for (let i = 0; i < 2; i++) {
        fireEvent.pointerDown(stage, { pointerId: 5, clientX: 300, clientY: 300, button: 0, pointerType: 'mouse' });
        fireEvent.pointerUp(stage, { pointerId: 5, clientX: 300, clientY: 300 });
      }
      expect(mainWindow().getAttribute('data-zoom')).toBe('1.00');
      expect(trackUi).toHaveBeenLastCalledWith('call.video_zoom', { value: 'reset' });
    } finally {
      restore();
    }
  });

  /** jsdom has no media pipeline: give a <video> an intrinsic size and announce it. */
  function setVideoShape(video: HTMLElement, width: number, height: number) {
    Object.defineProperty(video, 'videoWidth', { configurable: true, get: () => width });
    Object.defineProperty(video, 'videoHeight', { configurable: true, get: () => height });
    act(() => {
      video.dispatchEvent(new Event('loadedmetadata'));
    });
  }

  const picture = () => screen.getByTestId('call-main-picture');
  const doubleTap = (el: HTMLElement) => {
    for (let i = 0; i < 2; i++) {
      fireEvent.pointerDown(el, { pointerId: 7, clientX: 300, clientY: 300, button: 0, pointerType: 'mouse' });
      fireEvent.pointerUp(el, { pointerId: 7, clientX: 300, clientY: 300 });
    }
  };

  it('zoomed in, the picture uses the whole call area and pans clamped to it; a double-tap returns to the window', async () => {
    const restore = desktopLayout();
    try {
      vi.mocked(trackUi).mockClear();
      const { controller } = renderApp();
      connectVideoCall(controller);
      // A portrait camera (720 x 1280) on a 1024 x 768 call area: fitted window 432 x 768.
      setVideoShape(remoteVideo(), 720, 1280);
      const stage = screen.getByTestId('call-stage');
      const mainWindow = () => screen.getByTestId('call-main-window');
      expect(mainWindow().style.width).toBe('432px');
      expect(mainWindow().getAttribute('data-zoom-viewport')).toBe('window');
      expect(mainWindow().className).toContain('overflow-hidden');

      // Exactly 2x around the centre.
      await act(async () => {
        fireEvent.wheel(stage, { ctrlKey: true, deltaY: -100 * Math.log(2), clientX: 0, clientY: 0 });
        await new Promise((r) => setTimeout(r, 300));
      });
      expect(mainWindow().getAttribute('data-zoom')).toBe('2.00');
      expect(trackUi).toHaveBeenCalledWith('call.video_zoom', { value: 'zoomed' });
      // The viewport is the whole call area: the picture is no longer clipped to its window.
      expect(mainWindow().getAttribute('data-zoom-viewport')).toBe('full');
      expect(mainWindow().className).toContain('overflow-visible');
      expect(stage.className).toContain('overflow-hidden');
      expect(stage.className).toContain('inset-0');

      // Pan far: 864 x 1536 in 1024 x 768. Narrower than the area: stays centred sideways (a
      // window clamp would have allowed 216 px); taller: stops where its edge meets the area's.
      act(() => {
        fireEvent.wheel(stage, { deltaX: 500, deltaY: -5000 });
      });
      expect(picture().style.transform).toBe('translate3d(0px, 384px, 0) scale(2)');
      act(() => {
        fireEvent.wheel(stage, { deltaX: -500, deltaY: 5000 });
      });
      expect(picture().style.transform).toBe('translate3d(0px, -384px, 0) scale(2)');

      // The controls and my small window stay above the zoomed video.
      const z = (el: HTMLElement) => Number(/\bz-(\d+)\b/.exec(el.className)![1]);
      expect(z(screen.getByTestId('call-controls'))).toBeGreaterThan(z(stage));
      expect(z(screen.getByTestId('call-pip'))).toBeGreaterThan(z(stage));

      doubleTap(stage);
      expect(mainWindow().getAttribute('data-zoom')).toBe('1.00');
      expect(mainWindow().getAttribute('data-zoom-viewport')).toBe('window');
      expect(picture().style.transform).toBe('');
      expect(trackUi).toHaveBeenLastCalledWith('call.video_zoom', { value: 'reset' });
    } finally {
      restore();
    }
  });

  it('a shared screen zooms over the whole area too; a camera beside it moves into its own small window', async () => {
    const restore = desktopLayout();
    try {
      const { controller } = renderApp();
      connectVideoCall(controller, { screenShareState: 'receiving', screenStream: fakeStream({ video: true }) });
      // A phone's portrait screen on a wide call area: side by side with the sharer's camera.
      setVideoShape(screen.getByLabelText("Asha's shared screen", { selector: 'video' }), 1080, 2340);
      const stage = screen.getByTestId('call-stage');
      expect(stage.getAttribute('data-layout')).toBe('side-by-side');
      expect(screen.getByTestId('call-side-window')).toBeTruthy();
      expect(screen.queryByTestId('call-peer-pip')).toBeNull();
      expect(screen.getByTestId('call-pip').getAttribute('data-pip-feed')).toBe('self');

      act(() => {
        for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { key: '+' });
      });
      expect(screen.getByTestId('call-main-window').getAttribute('data-zoom-viewport')).toBe('full');
      expect(stage.getAttribute('data-layout')).toBe('main');
      expect(screen.queryByTestId('call-side-window')).toBeNull();
      // Both cameras still on screen, each in its own small window above the zoomed share.
      expect(screen.getByTestId('call-peer-pip').getAttribute('data-pip-feed')).toBe('peer');
      expect(screen.getByTestId('call-pip').getAttribute('data-pip-feed')).toBe('self');

      doubleTap(stage);
      expect(stage.getAttribute('data-layout')).toBe('side-by-side');
      expect(screen.queryByTestId('call-peer-pip')).toBeNull();
    } finally {
      restore();
    }
  });

  it('during a screen share both camera windows are shown (theirs and mine), respecting the hide toggles', () => {
    const { controller } = renderApp();
    const remoteStream = fakeStream({ video: true });
    connectVideoCall(controller, { remoteStream, screenShareState: 'receiving', screenStream: fakeStream({ video: true }) });
    expect(screen.getByTestId('call-stage').getAttribute('data-big-feed')).toBe('share');
    const theirs = screen.getByTestId('call-peer-pip');
    const mine = screen.getByTestId('call-pip');
    expect(theirs.getAttribute('data-pip-feed')).toBe('peer');
    expect(within(theirs).getByLabelText("Asha's video", { selector: 'video' })).toBeTruthy();
    expect(mine.getAttribute('data-pip-feed')).toBe('self');
    expect(within(mine).getByLabelText('Your video', { selector: 'video' })).toBeTruthy();
    expect(theirs).not.toBe(mine);

    // My video hidden: only my window goes.
    act(() => controller.emit({ selfView: { full: false, widget: false } }));
    expect(screen.queryByTestId('call-pip')).toBeNull();
    expect(screen.getByTestId('call-peer-pip')).toBeTruthy();
    // Their video hidden: their window shows their name instead of video; audio keeps playing.
    act(() => controller.emit({ peerVideo: false }));
    const placeholder = screen.getByTestId('call-peer-pip');
    expect(placeholder.querySelector('video')).toBeNull();
    expect(placeholder.textContent).toContain('Asha');
    expect((remoteAudio() as HTMLMediaElement & { srcObject: unknown }).srcObject).toBe(remoteStream);
  });

  it("the other person's camera window can be dragged anywhere and snaps to corners, without reporting call.self_view_move", () => {
    const restore = desktopLayout();
    try {
      vi.mocked(trackUi).mockClear();
      const { controller } = renderApp();
      connectVideoCall(controller, { screenShareState: 'receiving', screenStream: fakeStream({ video: true }) });
      const theirs = screen.getByTestId('call-peer-pip');
      expect(theirs.getAttribute('data-track-exempt')).toMatch(/^gesture: /);
      // 120 x 180 (desktop, shape not yet known), starting top-left; mine starts top-right.
      expect(theirs.getAttribute('data-pip-corner')).toBe('top-leading');
      expect(theirs.style.transform).toBe('translate3d(12px, 12px, 0)');
      expect(screen.getByTestId('call-pip').style.transform).toBe('translate3d(892px, 12px, 0)');

      const drag = (from: { x: number; y: number }, to: { x: number; y: number }) => {
        fireEvent.pointerDown(theirs, { pointerId: 3, clientX: from.x, clientY: from.y, button: 0, pointerType: 'mouse' });
        fireEvent.pointerMove(theirs, { pointerId: 3, clientX: to.x, clientY: to.y });
        fireEvent.pointerUp(theirs, { pointerId: 3, clientX: to.x, clientY: to.y });
      };
      drag({ x: 50, y: 50 }, { x: 450, y: 350 }); // to (412, 312): no corner near
      expect(theirs.style.transform).toBe('translate3d(412px, 312px, 0)');
      expect(theirs.getAttribute('data-pip-corner')).toBe('free');

      drag({ x: 450, y: 350 }, { x: 450 + 860 - 412, y: 350 + 560 - 312 }); // to (860, 560)
      expect(theirs.style.transform).toBe('translate3d(892px, 576px, 0)'); // 1024-12-120, 768-12-180
      expect(theirs.getAttribute('data-pip-corner')).toBe('bottom-trailing');

      // Never outside the call area.
      drag({ x: 900, y: 600 }, { x: 5000, y: -5000 });
      expect(theirs.style.transform).toBe('translate3d(892px, 12px, 0)');
      expect(trackUi).not.toHaveBeenCalledWith('call.self_view_move', expect.anything());
      // The zoom / pan underneath never saw these presses.
      expect(screen.getByTestId('call-main-window').getAttribute('data-zoom')).toBe('1.00');
    } finally {
      restore();
    }
  });

});

describe('Minimize call — helpers', () => {
  it('formats the duration as m:ss, then h:mm:ss', () => {
    expect(formatCallDuration(0)).toBe('0:00');
    expect(formatCallDuration(65_400)).toBe('1:05');
    expect(formatCallDuration(3_600_000 + 2 * 60_000 + 3_000)).toBe('1:02:03');
    expect(formatCallDuration(-5)).toBe('0:00');
  });
});

describe('Reconnecting — a connected call whose connection dropped', () => {
  it('shows "Reconnecting…" on the full-screen video call and clears it once connected again', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    expect(screen.queryByTestId('call-reconnecting')).toBeNull();

    act(() => controller.emit({ reconnecting: true }));
    expect(screen.getByTestId('call-reconnecting').textContent).toBe('Reconnecting…');

    act(() => controller.emit({ reconnecting: false }));
    expect(screen.queryByTestId('call-reconnecting')).toBeNull();
  });

  it('shows it in the minimized widget instead of the duration', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();
    expect(screen.getByTestId('call-widget-status').textContent).toMatch(/^1:0\d$/);

    act(() => controller.emit({ reconnecting: true }));
    expect(screen.getByTestId('call-widget-status').textContent).toBe('Reconnecting…');

    act(() => controller.emit({ reconnecting: false }));
    expect(screen.getByTestId('call-widget-status').textContent).toMatch(/^1:0\d$/);
  });

  it('shows it as the status line of an audio call', () => {
    const { controller } = renderApp();
    act(() =>
      controller.emit({ active: true, state: 'connected', media: 'AUDIO', peerName: 'Asha', reconnecting: true })
    );
    expect(screen.getAllByText('Reconnecting…').length).toBeGreaterThan(0);
    expect(screen.queryByText('Call connected', { selector: 'p:not(.sr-only)' })).toBeNull();

    act(() => controller.emit({ reconnecting: false }));
    expect(screen.queryAllByText('Reconnecting…')).toHaveLength(0);
  });
});

describe("The other person's video (call.peer_video): one setting for both modes", () => {
  it('full screen: shown by default; hiding it shows their name, keeps audio, and holds when minimized', () => {
    vi.mocked(trackUi).mockClear();
    const { controller } = renderApp();
    const remoteStream = fakeStream({ video: true });
    connectVideoCall(controller, { remoteStream });
    expect(screen.getByTestId('call-surface').getAttribute('data-peer-video')).toBe('shown');
    expect(remoteVideo()).toBeTruthy();

    const hide = screen.getByRole('button', { name: "Hide Asha's video" });
    expect(uiInteractionFromTarget(hide)).toMatchObject({ elementId: 'call.peer_video', value: 'off' });
    expect(hide.getAttribute('data-track-exempt')).toBeNull();
    fireEvent.click(hide);
    expect(controller.setPeerVideo).toHaveBeenCalledWith(false);

    act(() => controller.emit({ peerVideo: false }));
    expect(screen.queryByLabelText("Asha's video", { selector: 'video' })).toBeNull();
    const placeholder = screen.getByTestId('call-peer-placeholder');
    expect(placeholder.textContent).toContain('Asha');
    expect(screen.getByTestId('call-peer-video-hidden').textContent).toContain('Video hidden');
    expect((remoteAudio() as HTMLMediaElement & { srcObject: unknown }).srcObject).toBe(remoteStream);
    // Nothing to watch: the controls do not auto-hide over a placeholder.
    expect(screen.getByTestId('call-surface').getAttribute('data-controls-visible')).toBe('true');
    const show = screen.getByRole('button', { name: "Show Asha's video" });
    expect(uiInteractionFromTarget(show)).toMatchObject({ elementId: 'call.peer_video', value: 'on' });

    // The same setting while minimized: a small window with their name, the controls reachable.
    minimize();
    const w = widget()!;
    expect(within(w).queryByLabelText("Asha's video", { selector: 'video' })).toBeNull();
    expect(within(w).getByTestId('call-widget-avatar').textContent).toBe('A');
    expect(within(w).getByTestId('call-widget-name').textContent).toBe('Asha');
    for (const name of ['Mute microphone', 'Expand call', 'Hang up']) {
      expect(within(w).getByRole('button', { name })).toBeTruthy();
    }
    const showMini = within(w).getByRole('button', { name: "Show Asha's video" });
    expect(uiInteractionFromTarget(showMini)).toMatchObject({ elementId: 'call.peer_video', value: 'on' });
    expect((remoteAudio() as HTMLMediaElement & { srcObject: unknown }).srcObject).toBe(remoteStream);
  });

  it('minimized: hiding it there also hides it on the full screen (and showing it again shows it in both)', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();
    const hide = within(widget()!).getByRole('button', { name: "Hide Asha's video" });
    expect(uiInteractionFromTarget(hide)).toMatchObject({ elementId: 'call.peer_video', value: 'off' });
    fireEvent.click(hide);
    expect(controller.setPeerVideo).toHaveBeenCalledWith(false);
    act(() => controller.emit({ peerVideo: false }));
    expect(within(widget()!).queryByLabelText("Asha's video", { selector: 'video' })).toBeNull();
    expect(within(widget()!).getByTestId('call-widget-avatar')).toBeTruthy();

    fireEvent.click(within(widget()!).getByRole('button', { name: 'Expand call' }));
    expect(screen.getByTestId('call-peer-placeholder')).toBeTruthy();
    expect(screen.queryByLabelText("Asha's video", { selector: 'video' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: "Show Asha's video" }));
    expect(controller.setPeerVideo).toHaveBeenLastCalledWith(true);
    act(() => controller.emit({ peerVideo: true }));
    expect(remoteVideo()).toBeTruthy();
    minimize();
    expect(within(widget()!).getByLabelText("Asha's video", { selector: 'video' })).toBeTruthy();
  });

  it('a new call starts with their video shown', () => {
    const { controller } = renderApp();
    connectVideoCall(controller, { peerVideo: false });
    expect(screen.queryByLabelText("Asha's video", { selector: 'video' })).toBeNull();
    act(() => controller.emit({ active: false, state: 'idle', localStream: null, remoteStream: null, connectedAt: null }));
    // The controller resets it when a call ends (see call-controller.test.ts); the next call:
    connectVideoCall(controller, { peerVideo: true });
    expect(remoteVideo()).toBeTruthy();
    expect(screen.getByRole('button', { name: "Hide Asha's video" })).toBeTruthy();
  });

  it('is not offered on a voice call', () => {
    const { controller } = renderApp();
    act(() => controller.emit({ active: true, state: 'connected', media: 'AUDIO', peerName: 'Asha', remoteStream: fakeStream() }));
    expect(screen.queryByRole('button', { name: /Asha's video/ })).toBeNull();
    minimize();
    expect(within(widget()!).queryByRole('button', { name: /Asha's video/ })).toBeNull();
  });
});
