import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { CallApi } from '../api/calls';
import { ProfileApi } from '../api/profile';
import { useAppStore } from '../store/app-store';
import { refreshUserStateInStore } from '../hooks/use-api';
import { ChatSettingsApi } from '../api/rest';
import { ChatEncryptionManager } from '../lib/chat-encryption';
import { CallSession, type CallSessionDeps } from '../lib/call-session';
import {
  GlobalCallController,
  type SessionFactoryParams,
  type StartCallArgs,
} from '../lib/call-controller';
import { createWebCaptionPorts, webCaptionsSupported } from '../lib/call-captions-web';
import { detectDeviceKind } from '../lib/call-device';
import { probeTranslatePairs } from '../lib/call-captions';
import { friendlyCallError, friendlyEndReason, isConversationSuspended } from '../lib/call-errors';
import { useToast } from '../components/common/Toast';
import { Screen, trackScreenView } from '../lib/analytics/analytics';
import { IncomingCallModal } from '../components/call/IncomingCallModal';
import { InCallScreen } from '../components/call/InCallScreen';

/**
 * App-level call provider. Mounted ONCE for a signed-in user (in {@link AppContent}), it owns the
 * single {@link GlobalCallController} so incoming calls ring on any screen — not only while a
 * conversation is open (OneHookBackend/docs/voice-video-calls.md §10). It renders the ring modal and
 * the in-call surface here, at the app root, and exposes {@link useCall} so a conversation's call
 * buttons start a call through the same controller.
 *
 * The in-call surface can be MINIMIZED into a floating widget so the user can keep chatting (and
 * sending media) during the call. That is purely a view mode owned here: the same InCallScreen stays
 * mounted, the call, its RTCPeerConnection and media elements are untouched, and the mode resets
 * when the call ends.
 */
interface CallContextValue {
  /** True while any call is being set up or is live (so conversation buttons disable). */
  active: boolean;
  /** The match a call is currently active for, if any. */
  activeMatchId: string | null;
  /** Start an outbound call from a conversation. */
  startCall(args: StartCallArgs): Promise<void>;
  /** Increments whenever a call ends, so a conversation can refresh its call-history timeline. */
  historyNonce: number;
}

const CallContext = createContext<CallContextValue | null>(null);

/** Access the app-wide call controller. Throws if used outside {@link CallProvider}. */
export function useCall(): CallContextValue {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error('useCall must be used within a CallProvider.');
  return ctx;
}

/**
 * Network changes for the §8.1 ICE refresh: the window `online` event, plus a change of the
 * connection TYPE where the Network Information API reports one (Chrome on Android). Bandwidth
 * estimate changes alone are ignored, so they do not trigger ICE restarts.
 */
function onNetworkChange(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener('online', listener);
  const connection = (navigator as Navigator & { connection?: EventTarget & { type?: string } }).connection;
  let lastType = connection?.type;
  const onConnectionChange = () => {
    if (connection?.type === undefined || connection.type === lastType) return;
    lastType = connection.type;
    listener();
  };
  connection?.addEventListener?.('change', onConnectionChange);
  return () => {
    window.removeEventListener('online', listener);
    connection?.removeEventListener?.('change', onConnectionChange);
  };
}

type WebLocks = {
  request(name: string, callback: () => Promise<void>): Promise<void>;
  query(): Promise<{ held?: { name?: string }[] }>;
};

function webLocks(): WebLocks | null {
  const locks = (typeof navigator !== 'undefined' ? (navigator as { locks?: WebLocks }).locks : undefined) ?? null;
  return locks && typeof locks.request === 'function' && typeof locks.query === 'function' ? locks : null;
}

/** Held by the tab running a call (released when it ends, or when the tab closes or crashes). */
function callLockName(userId: string): string {
  return `onehook-call-session:${userId}`;
}

/** This device's cameras (§8): video inputs, labelled once camera permission has been granted. */
async function listCameras(): Promise<{ deviceId: string; label: string }[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput' && d.deviceId)
    .map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

function onDeviceChange(listener: () => void): () => void {
  const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!mediaDevices?.addEventListener) return () => undefined;
  mediaDevices.addEventListener('devicechange', listener);
  return () => mediaDevices.removeEventListener('devicechange', listener);
}

function buildController(currentUserId: string): GlobalCallController {
  const deviceLanguage =
    (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
  const deviceKind = detectDeviceKind(
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { userAgentData?: { mobile?: boolean } })
      : null
  );
  const canSendScreen =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  const makeSession = (params: SessionFactoryParams): CallSession | null => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices) return null;
    const crypto = new ChatEncryptionManager(currentUserId);
    const deps: CallSessionDeps = {
      api: CallApi,
      crypto,
      createPeerConnection: (config) => new RTCPeerConnection(config),
      getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
      onNetworkChange,
      deviceKind,
      getTranslatePairs: () => probeTranslatePairs(createWebCaptionPorts()?.translator ?? null, deviceLanguage),
    };
    if (typeof navigator.mediaDevices.getDisplayMedia === 'function') {
      // Called synchronously from the Share click (getDisplayMedia needs the user gesture).
      deps.getDisplayMedia = (constraints) => navigator.mediaDevices.getDisplayMedia(constraints);
    }
    return new CallSession(deps, {
      role: params.role,
      selfUserId: params.selfUserId,
      peerId: params.peerId,
      matchId: params.matchId,
      media: params.media,
      callId: params.callId,
      callerDeviceId: params.callerDeviceId,
      handlers: params.handlers,
    });
  };

  return new GlobalCallController({
    currentUserId,
    subscribeToCallEvents: CallApi.subscribeToCallEvents,
    declineCall: CallApi.declineCall,
    makeSession,
    resolvePeer: async (matchId: string) => {
      // The partner comes from the state's hooks; a call on a hook formed moments ago re-reads it.
      const findPeer = () => useAppStore.getState().userState?.hooks.find((h) => h.matchId === matchId)?.peerId;
      let peerId = findPeer();
      if (!peerId) {
        await refreshUserStateInStore();
        peerId = findPeer();
      }
      let peerName = 'Your Match';
      try {
        if (peerId) {
          // Chat profile through the state's chat view pass (names every hook partner).
          const profile = await ProfileApi.getChat(peerId);
          peerName = profile?.displayName || 'Your Match';
        }
      } catch {
        /* best effort — a generic label still rings the call */
      }
      return { peerId: peerId || '', peerName };
    },
    friendlyError: (error: unknown) => {
      // Refused because the hook is suspended: the state we hold is stale, so re-read it (the chat
      // then shows as paused, with its composer and call buttons locked).
      if (isConversationSuspended(error)) void refreshUserStateInStore();
      return friendlyCallError(error);
    },
    makeCaptionPorts: () => createWebCaptionPorts(),
    captionsSupported: webCaptionsSupported(),
    getHelpTranslateCaptions: async () => {
      try {
        const settings = await ChatSettingsApi.get();
        return Boolean(settings.helpTranslateCaptions);
      } catch {
        return false;
      }
    },
    deviceLanguage,
    canSendScreen,
    listCameras,
    onDeviceChange,
    // Cold-start recovery (§8.1): end a call this device still holds from before a reload.
    getActiveCall: CallApi.getActiveCall,
    endCall: CallApi.endCall,
    callDeviceId: () => new ChatEncryptionManager(currentUserId).callDeviceId(),
    holdCallLock: () => {
      const locks = webLocks();
      if (!locks) return () => undefined;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      void locks.request(callLockName(currentUserId), () => held).catch(() => undefined);
      return () => release();
    },
    callLiveInAnotherTab: async () => {
      const locks = webLocks();
      // Without Web Locks another tab's call cannot be ruled out, so recovery does nothing.
      if (!locks) return true;
      try {
        const state = await locks.query();
        return (state.held ?? []).some((lock) => lock.name === callLockName(currentUserId));
      } catch {
        return true;
      }
    },
  });
}

export function CallProvider({ currentUserId, children }: { currentUserId: string; children: ReactNode }) {
  const { showToast } = useToast();

  const controller = useMemo(() => buildController(currentUserId), [currentUserId]);
  const subscribe = useMemo(() => controller.subscribe.bind(controller), [controller]);
  const getSnapshot = useMemo(() => controller.getSnapshot.bind(controller), [controller]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);

  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);

  // Full screen vs the floating widget. Every call starts full screen.
  const [minimized, setMinimized] = useState(false);
  useEffect(() => {
    if (!snapshot.active) setMinimized(false);
  }, [snapshot.active]);

  // Report a CALL screen_view when the call surface (ring or in-call) first appears.
  const callUiVisible = snapshot.active || Boolean(snapshot.incoming);
  const callUiWasVisible = useRef(false);
  useEffect(() => {
    if (callUiVisible && !callUiWasVisible.current) trackScreenView(Screen.CALL);
    callUiWasVisible.current = callUiVisible;
  }, [callUiVisible]);

  // Surface call errors and non-trivial end reasons (busy, missed, declined…) as toasts.
  useEffect(() => {
    if (snapshot.error) {
      showToast(snapshot.error, 'error');
      controller.clearError();
    }
  }, [snapshot.error, controller, showToast]);

  useEffect(() => {
    if (snapshot.lastEndReason) {
      const note = friendlyEndReason(snapshot.lastEndReason);
      if (note) showToast(note, 'info');
      controller.clearEnded();
    }
  }, [snapshot.lastEndReason, controller, showToast]);

  const value = useMemo<CallContextValue>(
    () => ({
      active: snapshot.active,
      activeMatchId: snapshot.activeMatchId,
      startCall: (args) => controller.startCall(args),
      historyNonce: snapshot.historyNonce,
    }),
    [snapshot.active, snapshot.activeMatchId, snapshot.historyNonce, controller]
  );

  return (
    <CallContext.Provider value={value}>
      {children}

      {/* Incoming-call ring — shows on ANY screen for a signed-in user. */}
      {snapshot.incoming && !snapshot.active && (
        <IncomingCallModal
          peerName={snapshot.incoming.peerName}
          media={snapshot.incoming.media}
          onAcceptVideo={() => void controller.acceptIncoming('VIDEO')}
          onAcceptAudio={() => void controller.acceptIncoming('AUDIO')}
          onDecline={() => void controller.declineIncoming()}
        />
      )}

      {/* In-call surface. */}
      {snapshot.active && (
        <InCallScreen
          peerName={snapshot.peerName}
          media={snapshot.media}
          state={snapshot.state}
          localStream={snapshot.localStream}
          remoteStream={snapshot.remoteStream}
          screenStream={snapshot.screenStream}
          muted={snapshot.muted}
          cameraOff={snapshot.cameraOff}
          canSendScreen={snapshot.canSendScreen}
          screenShareState={snapshot.screenShareState}
          screenRequest={snapshot.screenRequest}
          screenShareNotice={snapshot.screenShareNotice}
          peerDevice={snapshot.peerDevice}
          selfView={snapshot.selfView}
          peerVideo={snapshot.peerVideo}
          cameras={snapshot.cameras}
          cameraId={snapshot.cameraId}
          captions={snapshot.captions}
          captionsSupported={snapshot.captionsSupported}
          onToggleMute={() => controller.toggleMute()}
          onToggleCamera={() => controller.toggleCamera()}
          // Synchronous all the way to getDisplayMedia, so the screen picker opens inside this click.
          onStartScreenShare={() => void controller.startScreenShare()}
          onStopScreenShare={() => controller.stopScreenShare()}
          onCancelScreenShare={() => controller.cancelScreenShare()}
          onSetSelfView={(surface, visible) => controller.setSelfView(surface, visible)}
          onSetPeerVideo={(visible) => controller.setPeerVideo(visible)}
          onSelectCamera={(deviceId) => void controller.selectCamera(deviceId)}
          onAcceptScreenShare={() => controller.acceptScreenShare()}
          onDeclineScreenShare={() => controller.declineScreenShare()}
          onEnableCaptions={() => void controller.enableCaptions()}
          onDisableCaptions={() => controller.disableCaptions()}
          onSelectCaptionLanguage={(lang) => void controller.setCaptionLanguage(lang)}
          onHangup={() => void controller.hangup()}
          reconnecting={snapshot.reconnecting}
          minimized={minimized}
          onMinimize={() => setMinimized(true)}
          onExpand={() => setMinimized(false)}
          connectedAt={snapshot.connectedAt}
        />
      )}
    </CallContext.Provider>
  );
}
