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
 *   - the widget can be dragged, and a drag does not count as a tap.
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
        sas: null,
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
import { clampWidgetOffset, formatCallDuration } from '../components/call/MinimizedCallWidget';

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
    expect(prompt.textContent).toContain('Asha wants to share their screen.');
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

  it('can be dragged; the drag does not count as a tap', () => {
    const { controller } = renderApp();
    connectVideoCall(controller);
    minimize();
    const w = widget()!;
    w.getBoundingClientRect = () =>
      ({
        left: 700,
        top: 120,
        right: 988,
        bottom: 370,
        width: 288,
        height: 250,
        x: 700,
        y: 120,
      }) as DOMRect;
    const body = within(w).getByTestId('call-widget-body');

    fireEvent.pointerDown(body, {
      pointerId: 1,
      clientX: 800,
      clientY: 200,
      button: 0,
      pointerType: 'mouse',
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 700, clientY: 260 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 700, clientY: 260 });
    fireEvent.click(body, { detail: 1 });

    expect(w.style.transform).toBe('translate3d(-100px, 60px, 0)');
    expect(widget()).toBeTruthy(); // the trailing click of a drag does not expand
  });
});

describe('Minimize call — helpers', () => {
  it('formats the duration as m:ss, then h:mm:ss', () => {
    expect(formatCallDuration(0)).toBe('0:00');
    expect(formatCallDuration(65_400)).toBe('1:05');
    expect(formatCallDuration(3_600_000 + 2 * 60_000 + 3_000)).toBe('1:02:03');
    expect(formatCallDuration(-5)).toBe('0:00');
  });

  it('keeps a dragged widget inside the viewport and safe areas', () => {
    const rect = { left: 700, top: 120, width: 288, height: 250 };
    const viewport = { width: 1000, height: 800 };
    const insets = { top: 20, bottom: 30, left: 0, right: 0 };
    // Far past the top-left corner: pinned at the margin inside the safe area.
    expect(
      clampWidgetOffset({ rect, origin: { x: 0, y: 0 }, dx: -2000, dy: -2000, viewport, insets })
    ).toEqual({
      x: 8 - 700,
      y: 28 - 120,
    });
    // Far past the bottom-right corner.
    expect(
      clampWidgetOffset({ rect, origin: { x: 0, y: 0 }, dx: 2000, dy: 2000, viewport, insets })
    ).toEqual({
      x: 1000 - 8 - 288 - 700,
      y: 800 - 30 - 8 - 250 - 120,
    });
    // A drag within bounds is applied as is, on top of the previous offset.
    expect(
      clampWidgetOffset({ rect, origin: { x: -50, y: 10 }, dx: -10, dy: 5, viewport, insets })
    ).toEqual({
      x: -60,
      y: 15,
    });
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
