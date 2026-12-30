// @vitest-environment jsdom
/**
 * "Ask Mr OneHook about messages and files", rendered in a DOM (jsdom + Testing Library):
 *
 *   - (the same MatchConversation harness) a conversation Chat says has ended is read-only;
 *   - the match chat's select mode (the real MatchConversation; its chat, call and live-location hooks
 *     are faked): which messages can be selected, the limits, a match whose history may not be used,
 *     Free vs Pro, the confirmation (nothing is sent before it; "Don't share" sends nothing), the
 *     upload of files after confirming, and the hand-off to the Mr OneHook chat;
 *   - message franking: only verifiable messages can be selected ("This message can't be verified");
 *     on confirm the messages are certified by Chat (CertifyMessages, purpose mr_onehook) and each file
 *     is uploaded with only its match and message ids; RESTRICTED_BY_PARTNER offers "Share only mine"
 *     or Cancel; PROOF_INVALID drops the message; a live location is confirmed and certified at the
 *     share's latest verified update (`liveUpdate`), and LIVE_UPDATE certifies its start point instead;
 *   - the Mr OneHook chat with that hand-off (the real MrOneHookChatBody and useMrOneHookChat, only the
 *     network faked): the exact request body (`ephemeralMessageContext` with the certificates and
 *     `userConfirmed: true`, plus `attachmentIds` and `attachmentCertificates` for match-chat files the
 *     context does not hold, certified when the turn is sent), MESSAGE_CERTIFICATE_INVALID (certify
 *     again once), ATTACHMENT_HASH_MISMATCH (the existing file error), a
 *     403 MESSAGE_CONTEXT_NOT_ALLOWED, and the server-requested context (`contextRequest`) answered with
 *     certificates, RESTRICTED_BY_PARTNER included;
 *   - the telemetry id and value of every control (resolved as the delegated click listener does).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AttachmentKind, AttachmentStatus, MrOneHookPlan } from 'onehook-mr-onehook-client';
import { mrOneHookClient } from '../api/external-sdk-clients';
import { ChatApi } from '../api/chat';
import { CertifyMessagesBadRequestError, ForbiddenError, type CertifyMessagesRequest } from 'onehook-api-client';
import { fakeFranking } from './support/franking';
import { CANT_BE_VERIFIED_COPY } from '../lib/message-certify';
import { MatchConversation, MrOneHookChatBody, type AskHandoff } from '../features/chat/ChatView';
import { TopBar } from '../app/TopBar';
import { ToastProvider } from '../components/common/Toast';
import {
  MESSAGE_CERTIFICATE_INVALID_COPY,
  MESSAGE_HISTORY_NOT_ALLOWED_COPY,
  useMrOneHookChat,
  type ConfirmedMessages,
} from '../lib/mr-onehook';
import { CHAT_WALLPAPERS } from '../lib/chat-appearance';
import { FREE_PLAN_FALLBACK_LIMITS, type MrOneHookPlanContext } from '../lib/mr-onehook-pro';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';
import { openMrOneHookPro } from '../store/mr-onehook-pro-store';
import { useAppStore } from '../store/app-store';
import { HOOK_COPY } from '../features/chat/hook-copy';
import { frameAttachment, type AttachmentEnvelope } from '../lib/chat-attachments';
import { frameStructuredContent } from '../lib/chat-structured';
import {
  ASK_HISTORY_NOT_ALLOWED_COPY,
  askCharacterLimitCopy,
  askMessageLimitCopy,
  isMessageHistoryNotAllowed,
  noteMessageHistoryNotAllowed,
  resetMessageHistoryPolicy,
} from '../lib/mr-onehook-ask';
import type { SelectedExcerpt } from '../lib/mr-onehook-excerpts';
import type { PendingAttachment } from '../lib/mr-onehook-attachments';

const fake = vi.hoisted(() => ({
  messages: [] as unknown[],
  resolveBlob: vi.fn(),
  send: vi.fn(async () => undefined),
  /** What `useLiveLocations` reports (replaced per test; stable between renders). */
  live: { sessions: {} } as { sessions: Record<string, unknown>; loadedAt?: number },
}));

vi.mock('heic2any', () => ({ default: vi.fn() }));

vi.mock('../api/external-sdk-clients', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/external-sdk-clients')>()),
  fetchIdToken: vi.fn(async () => 'test-token'),
}));

vi.mock('../store/mr-onehook-pro-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/mr-onehook-pro-store')>()),
  openMrOneHookPro: vi.fn(),
}));

vi.mock('../lib/analytics/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/analytics/analytics')>()),
  trackUi: vi.fn(),
  trackScreenView: vi.fn(),
  trackConversationOpened: vi.fn(),
}));

// The conversation's E2EE message hook: the decrypted messages of this test, nothing on the network.
vi.mock('../hooks/use-api', async (importOriginal) => {
  const noop = () => undefined;
  const cache = {
    peek: () => undefined,
    resolve: () => new Promise<string>(() => undefined),
    resolveBlob: (...args: unknown[]) => fake.resolveBlob(...args),
  };
  const stable = {
    loading: false,
    error: null,
    sendMessage: fake.send,
    sendAttachment: async () => undefined,
    retryAttachment: async () => undefined,
    attachmentTransfers: {},
    attachmentCache: cache,
    markAsDelivered: noop,
    markAsRead: noop,
    refetch: async () => undefined,
    loadEvidenceWindow: async () => [],
    hasUndecryptable: false,
    historyHorizon: undefined,
    openLiveUpdate: undefined,
    sealPayload: async () => ({ ciphertext: '', commitment: '' }),
  };
  return {
    ...(await importOriginal<typeof import('../hooks/use-api')>()),
    useChatMessages: () => ({ ...stable, messages: fake.messages }),
  };
});
vi.mock('../hooks/use-calls', async (importOriginal) => {
  const eligibility = { locked: false, lockMessage: '', reason: null, recheck: () => undefined };
  return {
    ...(await importOriginal<typeof import('../hooks/use-calls')>()),
    useCallEligibility: () => eligibility,
  };
});
vi.mock('../app/CallProvider', async (importOriginal) => {
  const call = { active: false, historyNonce: 0, startCall: async () => undefined };
  return { ...(await importOriginal<typeof import('../app/CallProvider')>()), useCall: () => call };
});
vi.mock('../api/calls', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/calls')>();
  return { ...actual, CallApi: { ...actual.CallApi, getCallHistory: async () => [] } };
});
vi.mock('../hooks/use-live-locations', () => ({ useLiveLocations: () => fake.live, useNow: () => Date.now() }));
vi.mock('../hooks/use-live-sharing', () => {
  const snapshot = { shares: {}, ended: {}, lowPower: false };
  const engine = { stop: async () => undefined, stopRemote: async () => undefined, share: () => undefined, begin: async () => undefined };
  return { useLiveSharing: () => snapshot, liveSharing: () => engine };
});

const MiB = 1024 * 1024;
const proLimits = { maxSessions: 3, attachmentsAllowed: true, maxAttachmentBytes: 5 * MiB, maxAttachmentsPerMessage: 3 };
const PRO: MrOneHookPlanContext = { plan: MrOneHookPlan.PRO, limits: proLimits, proVisible: true };
const FREE: MrOneHookPlanContext = { plan: MrOneHookPlan.FREE, limits: FREE_PLAN_FALLBACK_LIMITS, proVisible: true };
const PRO_OFF: MrOneHookPlanContext = { plan: MrOneHookPlan.FREE, limits: FREE_PLAN_FALLBACK_LIMITS, proVisible: false };

const MATCH = 'match-1';
const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

const envelope = (over: Partial<AttachmentEnvelope> = {}): AttachmentEnvelope => ({
  v: 1,
  kind: 'file',
  objectKey: `${MATCH}/obj-1`,
  contentKey: 'a2V5',
  nonce: 'bm9uY2U=',
  mime: 'application/pdf',
  name: 'ticket.pdf',
  size: 2048,
  ...over,
});

type View = {
  messageId: string;
  matchId: string;
  senderId: string;
  ciphertext: string;
  timestamp: number;
  status: string;
  undecryptable?: boolean;
  verifiable?: boolean;
  franking?: ReturnType<typeof fakeFranking>;
};
/** A chat message as the hook holds it: verifiable (its franking commitment checked out) by default. */
const view = (messageId: string, senderId: string, ciphertext: string, timestamp: number, over: Partial<View> = {}): View => ({
  messageId,
  matchId: MATCH,
  senderId,
  ciphertext,
  timestamp,
  status: 'READ',
  ...(over.undecryptable || over.verifiable === false ? {} : { verifiable: true, franking: fakeFranking(ciphertext) }),
  ...over,
});

/** A conversation with every kind of message the select mode must tell apart. */
const conversation = (): View[] => [
  view('hi', 'me', 'Hi Riya!', T0),
  view('reply', 'peer-1', 'Dinner at 8 on Friday?', T0 + 60_000),
  view('locked', 'peer-1', '', T0 + 120_000, { undecryptable: true }),
  view('unreadable', 'peer-1', '[Unable to decrypt]', T0 + 180_000),
  view('failed', 'me', 'this one did not send', T0 + 240_000, { status: 'FAILED' }),
  view('place', 'peer-1', frameStructuredContent({ v: 1, type: 'location', lat: 12.97, lon: 77.59 }), T0 + 300_000),
  view('ticket', 'peer-1', frameAttachment(envelope()), T0 + 360_000),
];

let onAsk: ReturnType<typeof vi.fn>;
function renderMatch(pro: MrOneHookPlanContext = PRO) {
  onAsk = vi.fn();
  return render(
    <ToastProvider>
      <MatchConversation
        matchId={MATCH}
        peerName="Riya"
        currentUserId="me-id"
        wallpaper={CHAT_WALLPAPERS[0]}
        pro={pro}
        onAskMrOneHook={onAsk as (handoff: AskHandoff) => void}
      />
    </ToastProvider>
  );
}

const entry = () => screen.getByRole('button', { name: /^Ask Mr OneHook about messages/ });
const checkbox = (name: RegExp) => screen.getByRole('checkbox', { name });
const bar = () => screen.getByTestId('ask-mr-onehook-bar');
const askButton = () => within(bar()).getAllByRole('button').at(-1) as HTMLButtonElement;
const dialog = () => screen.getByRole('dialog');

let uploadSpy: ReturnType<typeof vi.spyOn>;
let chatSpy: ReturnType<typeof vi.spyOn>;
let certifySpy: ReturnType<typeof vi.spyOn>;
/** The certificate the fake Chat returns for a list of message ids. */
const certFor = (ids: string[]) =>
  `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify({ items: ids.map((messageId) => ({ messageId })) })).toString('base64url')}.c2ln`;
const certifiedIds = () =>
  certifySpy.mock.calls.map((c) => (c[0] as CertifyMessagesRequest).proofs.map((p) => p.messageId));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  if (typeof Blob.prototype.arrayBuffer !== 'function') {
    Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    };
  }
});

beforeEach(() => {
  window.localStorage?.clear();
  resetMessageHistoryPolicy();
  fake.send.mockClear();
  fake.messages = conversation();
  fake.live = { sessions: {} };
  fake.resolveBlob.mockReset();
  fake.resolveBlob.mockImplementation(async () => new Blob([new Uint8Array(2048)], { type: 'application/pdf' }));
  vi.mocked(openMrOneHookPro).mockClear();
  let n = 0;
  uploadSpy = vi.spyOn(mrOneHookClient, 'uploadChatAttachment').mockImplementation((async () => {
    n += 1;
    return {
      $metadata: {},
      attachment: { attachmentId: `att-${n}`, status: AttachmentStatus.READY, kind: AttachmentKind.DOCUMENT },
    };
  }) as never);
  certifySpy = vi.spyOn(ChatApi, 'certifyMessages').mockImplementation(async (req: CertifyMessagesRequest) => ({
    $metadata: {},
    certificate: certFor(req.proofs.map((p) => p.messageId)),
    expiresAt: T0 + 900_000,
    items: [],
  }));
  chatSpy = vi.spyOn(mrOneHookClient, 'productConnectionChat').mockImplementation((async () => ({
    $metadata: {},
    reply: 'Sounds like a yes to Friday.',
    mood: 'Happy',
    needsMoreContext: false,
    plan: MrOneHookPlan.PRO,
  })) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});


it('moves the timer to the header and applies it to a message without sending on Shift+Enter', async () => {
  render(<TopBar activeTab="MATCHES" onNavigateToDiscovery={() => {}} />);
  renderMatch();
  const timer = screen.getByRole('combobox', { name: 'Disappearing messages timer' });
  expect(timer.closest('#topbar-chat-tools')).toBeTruthy();
  expect(timer).toHaveProperty('value', '0');
  fireEvent.change(timer, { target: { value: '86400' } });
  const message = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(message, { target: { value: 'Saturday?' } });
  fireEvent.keyDown(message, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(message, { key: 'Enter', isComposing: true });
  expect(fake.send).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(message, { key: 'Enter' }); });
  expect(fake.send).toHaveBeenCalledWith('Saturday?', { expireSeconds: 86400 });
});

describe('a conversation Chat says has ended (403 CONVERSATION_ENDED, lib/chat-refusals.ts)', () => {
  afterEach(() => useAppStore.setState({ endedMatchIds: new Set() }));

  it('is read-only: the ended notice and composer, as for a refused write', () => {
    renderMatch();
    expect(screen.queryByText(HOOK_COPY.endedBody, { exact: false })).toBeNull();
    cleanup();
    useAppStore.getState().markConversationEnded(MATCH);
    renderMatch();
    expect(screen.queryByLabelText('Disappearing messages timer')).toBeNull();
    expect(screen.getAllByText(HOOK_COPY.endedBody, { exact: false }).length).toBeGreaterThan(0);
  });
});

describe('the match chat: select mode', () => {
  it('one entry point for messages and files, reporting chat.select_open = header', () => {
    renderMatch();
    expect(entry().textContent).toContain('Ask Mr OneHook about messages and files');
    expect(uiInteractionFromTarget(entry())).toEqual({ elementId: 'chat.select_open', action: 'tap', value: 'header' });
    // With Pro off in this environment, only messages are offered.
    cleanup();
    renderMatch(PRO_OFF);
    expect(entry().textContent).toContain('Ask Mr OneHook about messages');
    expect(entry().textContent).not.toContain('files');
  });

  it('every readable message gets a checkbox (text, a location, a file); not locked, unreadable or failed', () => {
    renderMatch();
    fireEvent.click(entry());
    const boxes = screen.getAllByRole('checkbox').map((b) => b.getAttribute('aria-label'));
    expect(boxes).toEqual([
      'Select the message “Hi Riya!” for Mr OneHook',
      'Select the message “Dinner at 8 on Friday?” for Mr OneHook',
      'Select the message “[Location] 12.97,77.59” for Mr OneHook',
      'Select ticket.pdf for Mr OneHook',
    ]);
    expect(bar().textContent).toContain('Select messages, or up to 3 photos or files');
  });

  it('keeps the selector next to each bubble and restores the draft on cancel', () => {
    renderMatch();
    const draft = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(draft, { target: { value: 'Unsent draft' } });
    fireEvent.click(entry());
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    for (const [label, mine] of [[/Hi Riya/, true], [/Dinner at 8/, false], [/ticket\.pdf/, false]] as const) {
      const toggle = checkbox(label);
      expect(toggle.previousElementSibling?.textContent).toMatch(label);
      expect(toggle.parentElement?.classList.contains('flex-row-reverse')).toBe(mine);
    }
    fireEvent.click(checkbox(/Hi Riya/));
    fireEvent.click(within(bar()).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveProperty('value', 'Unsent draft');
    expect(fake.send).not.toHaveBeenCalled();
  });

  it('a message and a file toggle with chat.select_toggle (selected / deselected)', () => {
    renderMatch();
    fireEvent.click(entry());
    const message = checkbox(/Dinner at 8/);
    expect(uiInteractionFromTarget(message)).toEqual({ elementId: 'chat.select_toggle', action: 'tap', value: 'selected' });
    fireEvent.click(message);
    expect(message.getAttribute('aria-checked')).toBe('true');
    expect(uiInteractionFromTarget(message)).toEqual({ elementId: 'chat.select_toggle', action: 'tap', value: 'deselected' });
    const file = checkbox(/ticket\.pdf/);
    expect(uiInteractionFromTarget(file)).toEqual({ elementId: 'chat.select_toggle', action: 'tap', value: 'selected' });
    fireEvent.click(file);
    expect(bar().textContent).toContain('1 message and 1 file selected');
    fireEvent.click(message);
    expect(message.getAttribute('aria-checked')).toBe('false');
    expect(bar().textContent).toContain('1 file selected');
  });

  it('Cancel in the bar reports chat.select_cancel and ends the selection', () => {
    renderMatch();
    fireEvent.click(entry());
    const cancel = within(bar()).getByRole('button', { name: 'Cancel' });
    expect(uiInteractionFromTarget(cancel)).toEqual({ elementId: 'chat.select_cancel', action: 'tap' });
    fireEvent.click(cancel);
    expect(screen.queryByTestId('ask-mr-onehook-bar')).toBeNull();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });
});

describe('the limits, in the bar', () => {
  it('30 messages at a time', () => {
    fake.messages = Array.from({ length: 31 }, (_, i) => view(`t${i}`, i % 2 ? 'peer-1' : 'me', `message number ${i}`, T0 + i * 1000));
    renderMatch();
    fireEvent.click(entry());
    const boxes = screen.getAllByRole('checkbox');
    for (const box of boxes.slice(0, 30)) fireEvent.click(box);
    expect(bar().textContent).toContain('30 messages selected');
    fireEvent.click(boxes[30]);
    expect(boxes[30].getAttribute('aria-checked')).toBe('false');
    expect(bar().textContent).toContain(askMessageLimitCopy(30));
  });

  it('12,000 characters in all', () => {
    fake.messages = [0, 1, 2, 3].map((i) => view(`c${i}`, 'me', `${i}`.repeat(4000), T0 + i * 1000));
    renderMatch();
    fireEvent.click(entry());
    const boxes = screen.getAllByRole('checkbox');
    for (const box of boxes.slice(0, 3)) fireEvent.click(box);
    fireEvent.click(boxes[3]);
    expect(boxes[3].getAttribute('aria-checked')).toBe('false');
    expect(bar().textContent).toContain(askCharacterLimitCopy(12000));
  });

  it('a file over 5 MB is still shared as its excerpt, and the confirmation says so', async () => {
    fake.messages = [view('big', 'me', frameAttachment(envelope({ name: 'video.mov', mime: 'video/quicktime', size: 6 * MiB })), T0)];
    renderMatch();
    fireEvent.click(entry());
    fireEvent.click(checkbox(/video\.mov/));
    expect(checkbox(/video\.mov/).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(askButton());
    expect(within(dialog()).getByTestId('ask-mr-onehook-confirm-notes').textContent).toContain(
      'video.mov is over 5 MB, so it is shared as its description only.'
    );
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    expect(onAsk).toHaveBeenCalledWith({
      items: [],
      excerpts: [{ messageId: 'big', speaker: 'self', sentAt: iso(T0), text: '[File: video.mov]' }],
      context: { certificates: [certFor(['big'])], historyTruncated: true, recertify: expect.any(Function) },
    });
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(fake.resolveBlob).not.toHaveBeenCalled();
  });

  it('with history not allowed, a file over 5 MB is refused with a notice', () => {
    noteMessageHistoryNotAllowed(MATCH);
    fake.messages = [view('big', 'me', frameAttachment(envelope({ name: 'video.mov', mime: 'video/quicktime', size: 6 * MiB })), T0)];
    renderMatch();
    fireEvent.click(entry());
    fireEvent.click(checkbox(/video\.mov/));
    expect(checkbox(/video\.mov/).getAttribute('aria-checked')).toBe('false');
    expect(bar().textContent).toContain('Files over 5 MB can’t be shared with Mr OneHook.');
  });
});

describe('a match whose history Mr OneHook may not use', () => {
  it('offers no message selection, says why, and keeps file selection', () => {
    noteMessageHistoryNotAllowed(MATCH);
    renderMatch();
    fireEvent.click(entry());
    expect(screen.getAllByRole('checkbox').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Select ticket.pdf for Mr OneHook',
    ]);
    expect(bar().textContent).toContain(`${ASK_HISTORY_NOT_ALLOWED_COPY} You can still select files.`);
    expect(bar().textContent).toContain('Select up to 3 photos or files');
  });

  it('without files on offer, the entry still opens to explain', () => {
    noteMessageHistoryNotAllowed(MATCH);
    renderMatch(PRO_OFF);
    fireEvent.click(entry());
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(bar().textContent).toContain('Nothing to select');
    expect(bar().textContent).toContain(ASK_HISTORY_NOT_ALLOWED_COPY);
  });

  it('a 403 MESSAGE_CONTEXT_NOT_ALLOWED on upload is explained and turns message selection off', async () => {
    uploadSpy.mockImplementation((async () => {
      throw Object.assign(new Error('forbidden'), { $metadata: { httpStatusCode: 403 }, error: 'MESSAGE_CONTEXT_NOT_ALLOWED' });
    }) as never);
    renderMatch();
    fireEvent.click(entry());
    fireEvent.click(checkbox(/ticket\.pdf/));
    fireEvent.click(askButton());
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    await waitFor(() => expect(bar().textContent).toContain("files they sent can't be shared"));
    expect(onAsk).not.toHaveBeenCalled();
    expect(isMessageHistoryNotAllowed(MATCH)).toBe(true);
    expect(screen.queryByRole('checkbox', { name: /Dinner at 8/ })).toBeNull();
  });
});

describe('Free plan', () => {
  it('messages alone: "Ask Mr OneHook" (chat.select_ask_mr_onehook) opens the confirmation', () => {
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    expect(askButton().textContent).toBe('Ask Mr OneHook');
    expect(uiInteractionFromTarget(askButton())).toEqual({ elementId: 'chat.select_ask_mr_onehook', action: 'tap' });
    fireEvent.click(askButton());
    expect(dialog()).toBeTruthy();
    expect(openMrOneHookPro).not.toHaveBeenCalled();
  });

  it('with a file: not blocked; the file goes as its excerpt and the confirmation offers Pro', async () => {
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(checkbox(/ticket\.pdf/));
    expect(askButton().textContent).toBe('Ask Mr OneHook');
    expect(uiInteractionFromTarget(askButton())).toEqual({ elementId: 'chat.select_ask_mr_onehook', action: 'tap' });
    fireEvent.click(askButton());
    expect(openMrOneHookPro).not.toHaveBeenCalled();
    const confirm = dialog();
    expect(within(confirm).getByRole('heading').textContent).toBe('Ask Mr OneHook about these 2 messages?');
    const items = within(confirm).getByTestId('ask-mr-onehook-confirm-items').querySelectorAll('li');
    expect([...items].map((li) => li.querySelector('p')!.textContent)).toEqual(['Dinner at 8 on Friday?', '[File: ticket.pdf]']);
    expect(within(confirm).getByTestId('ask-mr-onehook-confirm-notes').textContent).toContain(
      'ticket.pdf is shared as its description only (type, name and caption). Sharing the files themselves needs Mr OneHook Pro.'
    );
    const getPro = within(confirm).getByRole('button', { name: 'Get Mr OneHook Pro' });
    expect(uiInteractionFromTarget(getPro)).toEqual({ elementId: 'chat.mr_onehook_get_pro', action: 'tap', value: 'ask_from_chat' });
    await act(async () => {
      fireEvent.click(within(confirm).getByRole('button', { name: 'Share & ask' }));
    });
    expect(onAsk).toHaveBeenCalledWith({
      items: [],
      excerpts: [
        { messageId: 'reply', speaker: 'match', sentAt: iso(T0 + 60_000), text: 'Dinner at 8 on Friday?' },
        { messageId: 'ticket', speaker: 'match', sentAt: iso(T0 + 360_000), text: '[File: ticket.pdf]' },
      ],
      context: { certificates: [certFor(['reply', 'ticket'])], historyTruncated: true, recertify: expect.any(Function) },
    });
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(fake.resolveBlob).not.toHaveBeenCalled();
  });

  it('"Get Mr OneHook Pro" in the confirmation opens the Pro screen, sends nothing and keeps the selection', () => {
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/ticket\.pdf/));
    fireEvent.click(askButton());
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Get Mr OneHook Pro' }));
    expect(openMrOneHookPro).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(checkbox(/ticket\.pdf/).getAttribute('aria-checked')).toBe('true');
    expect(onAsk).not.toHaveBeenCalled();
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('only files, with history not allowed: "Get Mr OneHook Pro" (ask_from_chat) opens the Pro screen', () => {
    noteMessageHistoryNotAllowed(MATCH);
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/ticket\.pdf/));
    expect(askButton().textContent).toBe('Get Mr OneHook Pro');
    expect(uiInteractionFromTarget(askButton())).toEqual({
      elementId: 'chat.mr_onehook_get_pro',
      action: 'tap',
      value: 'ask_from_chat',
    });
    fireEvent.click(askButton());
    expect(openMrOneHookPro).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(checkbox(/ticket\.pdf/).getAttribute('aria-checked')).toBe('true');
    expect(uploadSpy).not.toHaveBeenCalled();
  });
});

describe('the confirmation', () => {
  it('shows exactly what will be shared; nothing is sent or uploaded before "Share & ask"', async () => {
    renderMatch(PRO);
    fireEvent.click(entry());
    // Picked out of order: the confirmation (and the request) are oldest first.
    fireEvent.click(checkbox(/ticket\.pdf/));
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(checkbox(/Hi Riya/));
    fireEvent.click(askButton());

    const confirm = dialog();
    expect(within(confirm).getByRole('heading').textContent).toBe('Ask Mr OneHook about these 2 messages and 1 file?');
    const items = within(confirm).getByTestId('ask-mr-onehook-confirm-items').querySelectorAll('li');
    expect(confirm.textContent).toContain('only these 2 messages and 1 file from your chat');
    expect(items).toHaveLength(3);
    expect([...items].flatMap((li) => [...li.querySelectorAll('p')].map((p) => p.textContent))).toEqual([
      'Hi Riya!',
      'Dinner at 8 on Friday?',
      '[File: ticket.pdf]',
      'ticket.pdf',
    ]);
    expect(within(confirm).queryByTestId('ask-mr-onehook-confirm-notes')).toBeNull();
    expect(items[0].textContent).toContain('You');
    expect(items[1].textContent).toContain('Riya');
    expect(confirm.textContent).toContain('from your chat with Riya');
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(fake.resolveBlob).not.toHaveBeenCalled();
    expect(chatSpy).not.toHaveBeenCalled();
    expect(certifySpy).not.toHaveBeenCalled();
    expect(onAsk).not.toHaveBeenCalled();

    const share = within(confirm).getByRole('button', { name: 'Share & ask' });
    expect(uiInteractionFromTarget(share)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'submit' });
    await act(async () => {
      fireEvent.click(share);
    });
    await waitFor(() => expect(onAsk).toHaveBeenCalledTimes(1));
    // The file was decrypted on this device and uploaded once, as the match's file from Riya.
    expect(fake.resolveBlob).toHaveBeenCalledWith(envelope(), MATCH);
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    // With only the two match-chat headers: the match and the message. No certificate in a header.
    expect(uploadSpy.mock.calls[0][0]).toMatchObject({ matchId: MATCH, messageId: 'ticket', fileName: 'ticket.pdf' });
    expect(uploadSpy.mock.calls[0][0]).not.toHaveProperty('certificate');
    expect(uploadSpy.mock.calls[0][0]).not.toHaveProperty('sender');
    // Chat certified the excerpts (purpose mr_onehook, oldest first); nothing is certified for the upload.
    expect(certifiedIds()).toEqual([['hi', 'reply', 'ticket']]);
    expect((certifySpy.mock.calls[0][0] as CertifyMessagesRequest).purpose).toBe('mr_onehook');
    expect((certifySpy.mock.calls[0][0] as CertifyMessagesRequest).proofs[0]).toEqual({
      messageId: 'hi',
      timestamp: T0,
      plaintext: Buffer.from('Hi Riya!').toString('base64'),
      frankingKey: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
    });
    const handoff = onAsk.mock.calls[0][0] as AskHandoff;
    expect(handoff.excerpts).toEqual([
      { messageId: 'hi', speaker: 'self', sentAt: iso(T0), text: 'Hi Riya!' },
      { messageId: 'reply', speaker: 'match', sentAt: iso(T0 + 60_000), text: 'Dinner at 8 on Friday?' },
      { messageId: 'ticket', speaker: 'match', sentAt: iso(T0 + 360_000), text: '[File: ticket.pdf]' },
    ]);
    expect(handoff.context?.certificates).toEqual([certFor(['hi', 'reply', 'ticket'])]);
    expect(handoff.items).toHaveLength(1);
    expect(handoff.items[0]).toMatchObject({
      attachmentId: 'att-1',
      status: 'ready',
      origin: { matchId: MATCH, sender: 'match', messageId: 'ticket' },
    });
    // Still nothing asked: the question comes next, in the Mr OneHook chat.
    expect(chatSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ask-mr-onehook-bar')).toBeNull();
  });

  it('messages only: confirming hands them over without any upload', async () => {
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(askButton());
    expect(within(dialog()).getByRole('heading').textContent).toBe('Ask Mr OneHook about this message?');
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    expect(onAsk).toHaveBeenCalledWith({
      items: [],
      excerpts: [{ messageId: 'reply', speaker: 'match', sentAt: iso(T0 + 60_000), text: 'Dinner at 8 on Friday?' }],
      context: { certificates: [certFor(['reply'])], historyTruncated: true, recertify: expect.any(Function) },
    });
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('"Don\'t share" sends nothing, reports chat.select_cancel and ends the selection', async () => {
    renderMatch(PRO);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(checkbox(/ticket\.pdf/));
    fireEvent.click(askButton());
    const cancel = within(dialog()).getByRole('button', { name: 'Don’t share' });
    expect(uiInteractionFromTarget(cancel)).toEqual({ elementId: 'chat.select_cancel', action: 'tap' });
    await act(async () => {
      fireEvent.click(cancel);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('ask-mr-onehook-bar')).toBeNull();
    expect(onAsk).not.toHaveBeenCalled();
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(fake.resolveBlob).not.toHaveBeenCalled();
    expect(chatSpy).not.toHaveBeenCalled();
    expect(certifySpy).not.toHaveBeenCalled();
  });

  it('marks a shortened message', () => {
    fake.messages = [view('long', 'peer-1', 'z'.repeat(4500), T0)];
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    fireEvent.click(askButton());
    const text = within(dialog()).getByTestId('ask-mr-onehook-confirm-items').querySelector('li p')!.textContent!;
    expect(text).toBe(`${'z'.repeat(4000)}…`);
    expect(dialog().textContent).toContain('Long messages are shortened to 4,000 characters');
  });
});

describe('the message menu: Copy and Ask Mr.OneHook (required on web, catalog 1.36.0)', () => {
  const openMenu = (index: number) => fireEvent.click(screen.getAllByRole('button', { name: 'Message actions' })[index]);
  const menuItem = (name: string) => screen.getByRole('menuitem', { name });
  let writeText: ReturnType<typeof vi.fn>;
  let write: ReturnType<typeof vi.fn>;
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;

  class FakeItem {
    constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
  }

  beforeEach(() => {
    writeText = vi.fn(async () => undefined);
    write = vi.fn(async (items: FakeItem[]) => {
      await Promise.all(items.flatMap((item) => Object.values(item.items)));
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, write } });
  });
  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = originalItem;
  });

  const contact = frameStructuredContent({
    v: 1, type: 'contact', displayName: 'Asha Rao', organization: 'Acme Studio',
    phones: [{ label: 'mobile', value: '+91 98765 43210' }], emails: [{ value: 'asha@example.com' }],
  });
  const photo = envelope({ kind: 'image', mime: 'image/png', name: 'sunset.png', caption: 'Sunset from the terrace', objectKey: `${MATCH}/obj-2` });
  const kinds = (): View[] => [
    view('text', 'me', 'Hi Riya!', T0),
    view('place', 'peer-1', frameStructuredContent({ v: 1, type: 'location', lat: 12.9716, lon: 77.5946, name: 'Cafe Mocha' }), T0 + 1000),
    view('card', 'peer-1', contact, T0 + 2000),
    view('file', 'peer-1', frameAttachment(envelope({ name: 'Itinerary.pdf', caption: 'Our plan for Sunday' })), T0 + 3000),
    view('photo', 'peer-1', frameAttachment(photo), T0 + 4000),
  ];

  it('Copy reports chat.message_copy and Ask Mr.OneHook reports chat.message_ask_mr_onehook, on every readable kind', () => {
    fake.messages = kinds();
    renderMatch();
    for (let i = 0; i < fake.messages.length; i++) {
      openMenu(i);
      expect(uiInteractionFromTarget(menuItem('Copy'))).toEqual({ elementId: 'chat.message_copy', action: 'tap' });
      expect(menuItem('Copy').hasAttribute('data-track-exempt')).toBe(false);
      const ask = menuItem('Ask Mr.OneHook');
      expect(uiInteractionFromTarget(ask)).toEqual({ elementId: 'chat.message_ask_mr_onehook', action: 'tap' });
      expect(ask.hasAttribute('data-track-exempt')).toBe(false);
      openMenu(i);
    }
  });

  it('Ask Mr.OneHook on a location selects it, as its T(m)', () => {
    fake.messages = kinds();
    renderMatch();
    openMenu(1);
    fireEvent.click(menuItem('Ask Mr.OneHook'));
    expect(checkbox(/Cafe Mocha/).getAttribute('aria-checked')).toBe('true');
  });

  it('Copy: text, a location with the Google Maps link, a contact and a file as T(m)', async () => {
    fake.messages = kinds();
    renderMatch();
    const copy = async (index: number) => {
      openMenu(index);
      await act(async () => {
        fireEvent.click(menuItem('Copy'));
      });
    };
    await copy(0);
    await copy(1);
    await copy(2);
    await copy(3);
    expect(writeText.mock.calls.map((c) => c[0])).toEqual([
      'Hi Riya!',
      '[Location] Cafe Mocha · 12.9716,77.5946\nhttps://www.google.com/maps/search/?api=1&query=12.9716,77.5946',
      '[Contact] Asha Rao · Acme Studio · +91 98765 43210 · asha@example.com',
      '[File: Itinerary.pdf] Our plan for Sunday',
    ]);
    expect(fake.resolveBlob).not.toHaveBeenCalled();
    expect(await screen.findAllByText('Message copied.')).not.toHaveLength(0);
  });

  it('Copy a photo: image/png plus T(m) as text/plain', async () => {
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = FakeItem;
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    fake.resolveBlob.mockImplementation(async () => png);
    fake.messages = kinds();
    renderMatch();
    openMenu(4);
    await act(async () => {
      fireEvent.click(menuItem('Copy'));
    });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(fake.resolveBlob).toHaveBeenCalledWith(photo, MATCH);
    const item = (write.mock.calls[0][0] as FakeItem[])[0];
    expect(await item.items['image/png']).toBe(png);
    const plain = (await item.items['text/plain']) as Blob;
    expect(plain.type).toBe('text/plain');
    const read = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(plain);
    });
    expect(read).toBe('[Photo] Sunset from the terrace');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('Copy a photo where the browser cannot write images: T(m) as text', async () => {
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined;
    fake.messages = kinds();
    renderMatch();
    openMenu(4);
    await act(async () => {
      fireEvent.click(menuItem('Copy'));
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('[Photo] Sunset from the terrace'));
    expect(write).not.toHaveBeenCalled();
  });

  it('no Copy for a failed message', () => {
    fake.messages = [view('failed', 'me', 'this one did not send', T0, { status: 'FAILED' })];
    renderMatch();
    openMenu(0);
    expect(screen.queryByRole('menuitem', { name: 'Copy' })).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The Mr OneHook chat with the hand-off
// ─────────────────────────────────────────────────────────────────────────────

const EXCERPTS: SelectedExcerpt[] = [
  { messageId: 'hi', speaker: 'self', sentAt: iso(T0), text: 'Hi Riya!' },
  { messageId: 'reply', speaker: 'match', sentAt: iso(T0 + 60_000), text: 'Dinner at 8 on Friday?' },
];
const CERT = certFor(['hi', 'reply']);
const context = (over: Partial<ConfirmedMessages> = {}): ConfirmedMessages => ({
  certificates: [CERT],
  historyTruncated: true,
  recertify: async () => [certFor(['hi', 'reply', 'again'])],
  ...over,
});
const READY_FILE: PendingAttachment = {
  localId: 'l-1',
  name: 'ticket.pdf',
  sizeBytes: 2048,
  contentType: 'application/pdf',
  origin: { matchId: MATCH, sender: 'match' },
  status: 'ready',
  attachmentId: 'att-9',
  kind: AttachmentKind.DOCUMENT,
};

function MatchChat({
  pro,
  handoff,
  certify,
}: {
  pro: MrOneHookPlanContext;
  handoff: AskHandoff;
  certify?: (ids: readonly string[]) => Promise<{ certificates: string[]; dropped: string[] }>;
}) {
  const chat = useMrOneHookChat({
    userId: '',
    scope: { type: 'match', matchId: MATCH },
    ...(certify ? { certifyContext: certify } : {}),
  });
  return (
    <MrOneHookChatBody
      chat={chat}
      wallpaper={CHAT_WALLPAPERS[0]}
      pro={pro}
      matchName="Riya"
      scopeType="connection"
      handoff={handoff}
      onHandoffTaken={() => undefined}
    />
  );
}

const renderMrOneHook = (
  handoff: AskHandoff,
  pro: MrOneHookPlanContext = PRO,
  certify?: (ids: readonly string[]) => Promise<{ certificates: string[]; dropped: string[] }>
) =>
  render(
    <ToastProvider>
      <MatchChat pro={pro} handoff={handoff} certify={certify} />
    </ToastProvider>
  );

const field = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
const sendButton = () => {
  const buttons = field().parentElement!.querySelectorAll('button');
  return buttons[buttons.length - 1] as HTMLButtonElement;
};
async function ask(text: string) {
  fireEvent.change(field(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(sendButton());
  });
}

describe('the Mr OneHook chat: the confirmed messages go with the next question', () => {
  it('shows what goes with the question; needs a question; sends ephemeralMessageContext with userConfirmed: true once', async () => {
    renderMrOneHook({ items: [], excerpts: EXCERPTS, context: context() }, FREE);
    const about = await screen.findByTestId('mr-onehook-asking-about');
    expect(about.textContent).toContain('Asking about 2 messages');
    expect(about.textContent).toContain('Hi Riya! · Dinner at 8 on Friday?');
    expect(field().placeholder).toBe('Ask about these messages…');
    // Nothing is sent without a question.
    expect(sendButton().disabled).toBe(true);
    expect(chatSpy).not.toHaveBeenCalled();

    await ask('Is she free on Friday?');
    expect(chatSpy).toHaveBeenCalledTimes(1);
    const body = chatSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toEqual({
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      message: 'Is she free on Friday?',
      matchId: MATCH,
      contextOptions: { includeProfile: true, includeMessageHistory: true },
      // Only Chat's certificates: Mr OneHook builds the excerpts (speaker, time, text) from them.
      ephemeralMessageContext: {
        certificates: [CERT],
        historyTruncated: true,
        userConfirmed: true,
      },
    });
    expect(JSON.stringify(body)).not.toContain('Dinner at 8');
    await screen.findByText('Sounds like a yes to Friday.');
    expect(screen.queryByTestId('mr-onehook-asking-about')).toBeNull();

    // The next question goes without them.
    await ask('And Saturday?');
    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect('ephemeralMessageContext' in (chatSpy.mock.calls[1][0] as object)).toBe(false);
  });

  it('distinguishes a file description from messages even after the upload is removed', async () => {
    const file = { ...READY_FILE, origin: { ...READY_FILE.origin!, messageId: 'ticket' } };
    const description = { ...EXCERPTS[1], messageId: 'ticket', text: '[File: ticket.pdf]' };
    renderMrOneHook({ items: [file], excerpts: [...EXCERPTS, description], context: context() });
    const about = await screen.findByTestId('mr-onehook-asking-about');
    expect(about.textContent).toContain('2 messages and 1 file description');
    fireEvent.click(screen.getByRole('button', { name: 'Remove ticket.pdf' }));
    expect(screen.queryByTestId('mr-onehook-attachment-chips')).toBeNull();
    expect(about.textContent).toContain('[File: ticket.pdf]');
    fireEvent.click(within(about).getByRole('button', { name: /Remove shared text/ }));
    expect(screen.queryByTestId('mr-onehook-asking-about')).toBeNull();
    expect(chatSpy).not.toHaveBeenCalled();
  });

  it('Pro: messages and files together send ephemeralMessageContext and attachmentIds', async () => {
    renderMrOneHook({ items: [READY_FILE], excerpts: EXCERPTS, context: context() }, PRO);
    await screen.findByTestId('mr-onehook-asking-about');
    expect(screen.getByTestId('mr-onehook-attachment-chips').textContent).toContain('ticket.pdf');
    await ask('What time is the flight?');
    const body = chatSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({
      message: 'What time is the flight?',
      matchId: MATCH,
      attachmentIds: ['att-9'],
      ephemeralMessageContext: { certificates: [CERT], historyTruncated: true, userConfirmed: true },
    });
  });

  it('removing them (chat.mr_onehook_context_share dismiss) sends the question without them', async () => {
    renderMrOneHook({ items: [], excerpts: EXCERPTS, context: context() });
    const remove = await screen.findByRole('button', { name: 'Remove the shared messages' });
    expect(uiInteractionFromTarget(remove)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'dismiss' });
    fireEvent.click(remove);
    expect(screen.queryByTestId('mr-onehook-asking-about')).toBeNull();
    await ask('Hello');
    expect('ephemeralMessageContext' in (chatSpy.mock.calls[0][0] as object)).toBe(false);
  });

  it('a 403 MESSAGE_CONTEXT_NOT_ALLOWED: explained, the messages are taken out, the question is kept', async () => {
    chatSpy.mockImplementationOnce((async () => {
      throw Object.assign(new Error('forbidden'), { $metadata: { httpStatusCode: 403 }, error: 'MESSAGE_CONTEXT_NOT_ALLOWED' });
    }) as never);
    renderMrOneHook({ items: [], excerpts: EXCERPTS, context: context() }, FREE);
    await screen.findByTestId('mr-onehook-asking-about');
    await ask('Is she free on Friday?');
    expect(await screen.findByText(MESSAGE_HISTORY_NOT_ALLOWED_COPY)).toBeTruthy();
    expect(screen.queryByTestId('mr-onehook-asking-about')).toBeNull();
    expect(field().value).toBe('Is she free on Friday?');
    expect(isMessageHistoryNotAllowed(MATCH)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Message franking: what can be certified, and Chat's answers
// ─────────────────────────────────────────────────────────────────────────────

/** How `callSdk` hands a Chat error to the app (ApiError with the SDK exception as details). */
async function chatError(status: number, code: string, extra: Record<string, unknown> = {}) {
  const { toApiError } = await import('../api/sdk-client');
  const sdk =
    status === 400
      ? new CertifyMessagesBadRequestError({ $metadata: { httpStatusCode: 400 }, message: code, error: code, code, ...extra })
      : new ForbiddenError({ $metadata: { httpStatusCode: status }, message: code, error: code, code });
  return toApiError(sdk);
}

describe('message franking in the select mode', () => {
  it('a message that can’t be verified is listed but refused, with "This message can’t be verified"', () => {
    fake.messages = [
      view('old', 'peer-1', 'sent before franking', T0, { verifiable: false }),
      view('new', 'peer-1', 'franked', T0 + 1000),
    ];
    renderMatch();
    fireEvent.click(entry());
    fireEvent.click(checkbox(/sent before franking/));
    expect(checkbox(/sent before franking/).getAttribute('aria-checked')).toBe('false');
    expect(bar().textContent).toContain(CANT_BE_VERIFIED_COPY);
    fireEvent.click(checkbox(/franked/));
    expect(checkbox(/franked/).getAttribute('aria-checked')).toBe('true');
  });

  it('a live location without a verified update is confirmed as its start point (what Chat certifies)', () => {
    fake.messages = [
      view(
        'live',
        'peer-1',
        frameStructuredContent({ v: 1, type: 'live_location', sessionId: 'abcdefgh-1234', startedAt: T0, expiresAt: T0 + 3_600_000, lat: 12.97, lon: 77.59 }),
        T0
      ),
    ];
    renderMatch();
    fireEvent.click(entry());
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    fireEvent.click(askButton());
    const text = within(dialog()).getByTestId('ask-mr-onehook-confirm-items').querySelector('li p')!.textContent;
    expect(text).toBe('[Live location] 12.97,77.59');
  });

  describe('a running live share with a verified update (message-franking.md §6a)', () => {
    const SESSION = '9965024e-6870-4ead-876a-87135e28a5cc';
    const startBody = frameStructuredContent({
      v: 1,
      type: 'live_location',
      sessionId: SESSION,
      startedAt: T0,
      expiresAt: T0 + 3_600_000,
      lat: 12.97,
      lon: 77.59,
    });
    const updateBytes = new TextEncoder().encode(
      frameStructuredContent({ v: 1, type: 'live_location_update', sessionId: SESSION, lat: 12.98, lon: 77.6, at: T0 + 60_000 })
    );
    const updateKey = new Uint8Array(32).fill(9);
    const share = (over: Record<string, unknown> = {}) => ({
      userId: 'me-id',
      sessionId: SESSION,
      at: T0 + 61_000,
      expiresAt: Date.now() + 3_600_000,
      ended: false,
      // The pin may be newer than the verified update: the confirmation shows what Chat certifies.
      position: { lat: 12.99, lon: 77.61, updatedAt: T0 + 70_000 },
      certified: { sessionId: SESSION, lat: 12.98, lon: 77.6, at: T0 + 60_000, franking: { plaintext: updateBytes, frankingKey: updateKey } },
      ...over,
    });
    const selectLiveAndConfirm = () => {
      fake.messages = [view('live', 'me', startBody, T0)];
      renderMatch(FREE);
      fireEvent.click(entry());
      fireEvent.click(screen.getAllByRole('checkbox')[0]);
      fireEvent.click(askButton());
      return within(dialog()).getByTestId('ask-mr-onehook-confirm-items').querySelector('li p')!.textContent;
    };

    it('the confirmation shows the verified update, and its proof carries liveUpdate', async () => {
      fake.live = { sessions: { [`me-id#${SESSION}`]: share() } };
      expect(selectLiveAndConfirm()).toBe('[Live location] 12.98,77.6');
      await act(async () => {
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
      });
      await waitFor(() => expect(onAsk).toHaveBeenCalledTimes(1));
      const proof = (certifySpy.mock.calls[0][0] as CertifyMessagesRequest).proofs[0];
      expect(proof.messageId).toBe('live');
      expect(proof.liveUpdate).toEqual({
        plaintext: Buffer.from(updateBytes).toString('base64'),
        frankingKey: Buffer.from(updateKey).toString('base64url'),
      });
    });

    it('PROOF_INVALID with reason LIVE_UPDATE certifies that message again once without liveUpdate (its start point)', async () => {
      fake.live = { sessions: { [`me-id#${SESSION}`]: share() } };
      const liveFailed = await chatError(400, 'PROOF_INVALID', { index: 0, reason: 'LIVE_UPDATE' });
      certifySpy.mockImplementationOnce(async () => {
        throw liveFailed;
      });
      selectLiveAndConfirm();
      await act(async () => {
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
      });
      await waitFor(() => expect(onAsk).toHaveBeenCalledTimes(1));
      const calls = certifySpy.mock.calls.map((c) => (c[0] as CertifyMessagesRequest).proofs);
      expect(calls).toHaveLength(2);
      expect(calls[0][0].liveUpdate).toBeDefined();
      expect(calls[1][0]).not.toHaveProperty('liveUpdate');
      expect(calls[1][0].messageId).toBe('live');
      // Not dropped: the message still goes, certified at its start point.
      expect((onAsk.mock.calls[0][0] as AskHandoff).excerpts.map((e) => e.messageId)).toEqual(['live']);
    });

    it('an ended share is confirmed and certified at its start point, without liveUpdate', async () => {
      fake.live = { sessions: { [`me-id#${SESSION}`]: share({ expiresAt: Date.now() - 1 }) } };
      expect(selectLiveAndConfirm()).toBe('[Live location] 12.97,77.59');
      await act(async () => {
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
      });
      await waitFor(() => expect(onAsk).toHaveBeenCalledTimes(1));
      expect((certifySpy.mock.calls[0][0] as CertifyMessagesRequest).proofs[0]).not.toHaveProperty('liveUpdate');
    });
  });

  it('RESTRICTED_BY_PARTNER offers sharing only your own messages (chat.mr_onehook_context_share submit)', async () => {
    const restricted = await chatError(403, 'RESTRICTED_BY_PARTNER');
    certifySpy.mockImplementationOnce(async () => {
      throw restricted;
    });
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Hi Riya/));
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(askButton());
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    const offer = await screen.findByTestId('ask-mr-onehook-restricted');
    expect(offer.textContent).toContain('Riya doesn’t allow sharing their messages or files with Mr.OneHook.');
    expect(onAsk).not.toHaveBeenCalled();
    const mine = within(offer).getByRole('button', { name: 'Share only mine' });
    const cancel = within(offer).getByRole('button', { name: 'Cancel' });
    expect(uiInteractionFromTarget(mine)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'submit' });
    expect(uiInteractionFromTarget(cancel)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'dismiss' });
    await act(async () => {
      fireEvent.click(mine);
    });
    await waitFor(() => expect(onAsk).toHaveBeenCalledTimes(1));
    expect(certifiedIds()).toEqual([['hi', 'reply'], ['hi']]);
    expect(onAsk.mock.calls[0][0]).toMatchObject({
      excerpts: [{ messageId: 'hi', speaker: 'self', text: 'Hi Riya!' }],
      context: { certificates: [certFor(['hi'])] },
    });
  });

  it('RESTRICTED_BY_PARTNER with only their messages: Cancel (dismiss) ends it and nothing is sent', async () => {
    const restricted = await chatError(403, 'RESTRICTED_BY_PARTNER');
    certifySpy.mockImplementation(async () => {
      throw restricted;
    });
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(askButton());
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    const offer = await screen.findByTestId('ask-mr-onehook-restricted');
    expect(within(offer).queryByRole('button', { name: 'Share only mine' })).toBeNull();
    fireEvent.click(within(offer).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('ask-mr-onehook-restricted')).toBeNull();
    expect(screen.queryByTestId('ask-mr-onehook-bar')).toBeNull();
    expect(onAsk).not.toHaveBeenCalled();
    expect(chatSpy).not.toHaveBeenCalled();
  });

  it('PROOF_INVALID drops that message and certifies the rest once more', async () => {
    const invalid = await chatError(400, 'PROOF_INVALID', { index: 1 });
    certifySpy.mockImplementationOnce(async () => {
      throw invalid;
    });
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Hi Riya/));
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(askButton());
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    await waitFor(() => expect(onAsk).toHaveBeenCalledTimes(1));
    expect(certifiedIds()).toEqual([['hi', 'reply'], ['hi']]);
    expect((onAsk.mock.calls[0][0] as AskHandoff).excerpts.map((e) => e.messageId)).toEqual(['hi']);
    // It is no longer offered as verifiable.
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    expect(bar().textContent).toContain(CANT_BE_VERIFIED_COPY);
  });

  it('NOT_A_PARTICIPANT stops: nothing is handed over', async () => {
    const gone = await chatError(403, 'NOT_A_PARTICIPANT');
    certifySpy.mockImplementation(async () => {
      throw gone;
    });
    renderMatch(FREE);
    fireEvent.click(entry());
    fireEvent.click(checkbox(/Dinner at 8/));
    fireEvent.click(askButton());
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Share & ask' }));
    });
    await waitFor(() => expect(bar().textContent).toContain('This conversation is no longer available.'));
    expect(onAsk).not.toHaveBeenCalled();
  });
});

describe('the Mr OneHook chat: match-chat files are bound in the turn (attachmentCertificates)', () => {
  const TICKET_FILE: PendingAttachment = { ...READY_FILE, origin: { matchId: MATCH, sender: 'match', messageId: 'ticket' } };
  const certifier = () => {
    let n = 0;
    return vi.fn(async (ids: readonly string[]) => {
      n += 1;
      return { certificates: [`${certFor([...ids])}${n}`], dropped: [] as string[] };
    });
  };
  const httpError = (status: number, error: string) =>
    Object.assign(new Error(error), { $metadata: { httpStatusCode: status }, error });

  it('a file whose message the context does not hold is certified when the turn is sent and goes in attachmentCertificates', async () => {
    const certify = certifier();
    renderMrOneHook({ items: [TICKET_FILE], excerpts: EXCERPTS, context: context() }, PRO, certify);
    await screen.findByTestId('mr-onehook-asking-about');
    expect(certify).not.toHaveBeenCalled();
    await ask('What time is the flight?');
    expect(certify).toHaveBeenCalledTimes(1);
    expect(certify).toHaveBeenCalledWith(['ticket']);
    expect(chatSpy.mock.calls[0][0]).toMatchObject({
      matchId: MATCH,
      attachmentIds: ['att-9'],
      attachmentCertificates: [`${certFor(['ticket'])}1`],
      ephemeralMessageContext: { certificates: [CERT], historyTruncated: true, userConfirmed: true },
    });
  });

  it('a file the context certificates already hold needs no attachmentCertificates', async () => {
    const certify = certifier();
    const covering = context({ certificates: [certFor(['hi', 'reply', 'ticket'])] });
    renderMrOneHook({ items: [TICKET_FILE], excerpts: EXCERPTS, context: covering }, PRO, certify);
    await screen.findByTestId('mr-onehook-asking-about');
    await ask('What time is the flight?');
    expect(certify).not.toHaveBeenCalled();
    expect(chatSpy.mock.calls[0][0]).not.toHaveProperty('attachmentCertificates');
    expect(chatSpy.mock.calls[0][0]).toMatchObject({ attachmentIds: ['att-9'] });
  });

  it('files only (the match does not allow its history): attachmentCertificates and no ephemeralMessageContext', async () => {
    const certify = certifier();
    renderMrOneHook({ items: [TICKET_FILE], excerpts: [] }, PRO, certify);
    await screen.findByTestId('mr-onehook-attachment-chips');
    await ask('What time is the flight?');
    const body = chatSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ matchId: MATCH, attachmentIds: ['att-9'], attachmentCertificates: [`${certFor(['ticket'])}1`] });
    expect(body).not.toHaveProperty('ephemeralMessageContext');
  });

  it('403 MESSAGE_CERTIFICATE_INVALID certifies the files again once and resends', async () => {
    chatSpy.mockImplementationOnce((async () => {
      throw httpError(403, 'MESSAGE_CERTIFICATE_INVALID');
    }) as never);
    const certify = certifier();
    renderMrOneHook({ items: [TICKET_FILE], excerpts: [] }, PRO, certify);
    await screen.findByTestId('mr-onehook-attachment-chips');
    await ask('What time is the flight?');
    await screen.findByText('Sounds like a yes to Friday.');
    expect(field()).toBeTruthy();
    expect(certify).toHaveBeenCalledTimes(2);
    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect((chatSpy.mock.calls[0][0] as { attachmentCertificates: string[] }).attachmentCertificates).toEqual([`${certFor(['ticket'])}1`]);
    expect((chatSpy.mock.calls[1][0] as { attachmentCertificates: string[] }).attachmentCertificates).toEqual([`${certFor(['ticket'])}2`]);
  });

  it('refused again: the existing file error, no third try, and the question is kept', async () => {
    chatSpy.mockImplementation((async () => {
      throw httpError(403, 'MESSAGE_CERTIFICATE_INVALID');
    }) as never);
    const certify = certifier();
    renderMrOneHook({ items: [TICKET_FILE], excerpts: [] }, PRO, certify);
    await screen.findByTestId('mr-onehook-attachment-chips');
    await ask('What time is the flight?');
    // The composer's notice, and the file's chip (marked failed: remove it first).
    expect((await screen.findAllByText('This file couldn’t be uploaded.')).length).toBeGreaterThanOrEqual(1);
    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect(certify).toHaveBeenCalledTimes(2);
    expect(field().value).toBe('What time is the flight?');
  });

  it('400 ATTACHMENT_HASH_MISMATCH is the existing file error', async () => {
    chatSpy.mockImplementationOnce((async () => {
      throw httpError(400, 'ATTACHMENT_HASH_MISMATCH');
    }) as never);
    const certify = certifier();
    renderMrOneHook({ items: [TICKET_FILE], excerpts: [] }, PRO, certify);
    await screen.findByTestId('mr-onehook-attachment-chips');
    await ask('What time is the flight?');
    // The composer's notice, and the file's chip (marked failed: remove it first).
    expect((await screen.findAllByText('This file couldn’t be uploaded.')).length).toBeGreaterThanOrEqual(1);
    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(certify).toHaveBeenCalledTimes(1);
    expect(field().value).toBe('What time is the flight?');
  });
});

describe('the Mr OneHook chat: certificates Mr OneHook refuses', () => {
  const refused = () =>
    Object.assign(new Error('forbidden'), { $metadata: { httpStatusCode: 403 }, error: 'MESSAGE_CERTIFICATE_INVALID' });

  it('403 MESSAGE_CERTIFICATE_INVALID certifies the same messages again once and resends', async () => {
    chatSpy.mockImplementationOnce((async () => {
      throw refused();
    }) as never);
    const recertify = vi.fn(async () => ['fresh.cert.x']);
    renderMrOneHook({ items: [], excerpts: EXCERPTS, context: context({ recertify }) }, FREE);
    await screen.findByTestId('mr-onehook-asking-about');
    await ask('Is she free on Friday?');
    await screen.findByText('Sounds like a yes to Friday.');
    expect(recertify).toHaveBeenCalledTimes(1);
    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect((chatSpy.mock.calls[0][0] as { ephemeralMessageContext: { certificates: string[] } }).ephemeralMessageContext.certificates).toEqual([CERT]);
    expect((chatSpy.mock.calls[1][0] as { ephemeralMessageContext: { certificates: string[] } }).ephemeralMessageContext.certificates).toEqual(['fresh.cert.x']);
  });

  it('refused again: an error, and no third try', async () => {
    chatSpy.mockImplementation((async () => {
      throw refused();
    }) as never);
    const recertify = vi.fn(async () => ['fresh.cert.x']);
    renderMrOneHook({ items: [], excerpts: EXCERPTS, context: context({ recertify }) }, FREE);
    await screen.findByTestId('mr-onehook-asking-about');
    await ask('Is she free on Friday?');
    expect(await screen.findByText(MESSAGE_CERTIFICATE_INVALID_COPY)).toBeTruthy();
    expect(recertify).toHaveBeenCalledTimes(1);
    expect(chatSpy).toHaveBeenCalledTimes(2);
  });
});

describe('the server-requested context (contextRequest) is answered with certificates', () => {
  const SELECTION: SelectedExcerpt[] = [
    { messageId: 'hi', speaker: 'self', sentAt: iso(T0), text: 'Hi Riya!' },
    { messageId: 'reply', speaker: 'match', sentAt: iso(T0 + 60_000), text: 'Dinner at 8 on Friday?' },
  ];
  function ContextChat({ certify }: { certify: (ids: readonly string[]) => Promise<{ certificates: string[]; dropped: string[] }> }) {
    const chat = useMrOneHookChat({
      userId: '',
      scope: { type: 'match', matchId: MATCH },
      resolveLocalExcerpts: () => ({ excerpts: SELECTION, historyTruncated: false }),
      certifyContext: certify,
    });
    return <MrOneHookChatBody chat={chat} wallpaper={CHAT_WALLPAPERS[0]} pro={FREE} matchName="Riya" scopeType="connection" />;
  }
  const needsContext = () =>
    chatSpy.mockImplementationOnce((async () => ({
      $metadata: {},
      reply: 'Let me look at your chat.',
      mood: 'Thinking',
      needsMoreContext: true,
      contextRequest: { requestId: '44444444-4444-4444-8444-444444444444', searchTerms: ['friday'], maxMessages: 8 },
      contextUsed: {},
      requestId: 'r1',
    })) as never);

  it('the review shows the local T(m); approving certifies exactly those messages and sends only certificates', async () => {
    needsContext();
    const certify = vi.fn(async (ids: readonly string[]) => ({ certificates: [certFor([...ids])], dropped: [] }));
    render(
      <ToastProvider>
        <ContextChat certify={certify} />
      </ToastProvider>
    );
    await ask('When is dinner?');
    expect(await screen.findByText('Dinner at 8 on Friday?')).toBeTruthy();
    expect(certify).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    const approve = screen.getByRole('button', { name: 'Share & continue' });
    expect(uiInteractionFromTarget(approve)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'submit' });
    await act(async () => {
      fireEvent.click(approve);
    });
    await screen.findByText('Sounds like a yes to Friday.');
    expect(field()).toBeTruthy();
    expect(certify).toHaveBeenCalledWith(['hi', 'reply']);
    expect(chatSpy.mock.calls[1][0]).toMatchObject({
      message: 'When is dinner?',
      contextRequestId: '44444444-4444-4444-8444-444444444444',
      ephemeralMessageContext: { certificates: [certFor(['hi', 'reply'])], historyTruncated: false, userConfirmed: true },
    });
  });

  it('RESTRICTED_BY_PARTNER (now enforced by Chat): offers only your own messages; "Share only mine" sends those', async () => {
    const { CertifyError } = await import('../lib/message-certify');
    needsContext();
    const certify = vi
      .fn(async (ids: readonly string[]) => ({ certificates: [certFor([...ids])], dropped: [] as string[] }))
      .mockRejectedValueOnce(new CertifyError('RESTRICTED_BY_PARTNER', 403));
    render(
      <ToastProvider>
        <ContextChat certify={certify} />
      </ToastProvider>
    );
    await ask('When is dinner?');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Share & continue' }));
    });
    expect(await screen.findByText('Riya doesn’t allow sharing their messages or files with Mr.OneHook.')).toBeTruthy();
    expect(screen.queryByText('Dinner at 8 on Friday?')).toBeNull();
    expect(chatSpy).toHaveBeenCalledTimes(1);
    const mine = screen.getByRole('button', { name: 'Share only mine' });
    expect(uiInteractionFromTarget(mine)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'submit' });
    await act(async () => {
      fireEvent.click(mine);
    });
    await screen.findByText('Sounds like a yes to Friday.');
    expect(certify.mock.calls.map((c) => c[0])).toEqual([['hi', 'reply'], ['hi']]);
    expect(chatSpy.mock.calls[1][0]).toMatchObject({
      ephemeralMessageContext: { certificates: [certFor(['hi'])], historyTruncated: true, userConfirmed: true },
    });
  });

  it('"Don’t share" (dismiss) sends nothing', async () => {
    needsContext();
    const certify = vi.fn(async () => ({ certificates: ['x.y.z'], dropped: [] }));
    render(
      <ToastProvider>
        <ContextChat certify={certify} />
      </ToastProvider>
    );
    await ask('When is dinner?');
    const dont = await screen.findByRole('button', { name: 'Don’t share' });
    expect(uiInteractionFromTarget(dont)).toEqual({ elementId: 'chat.mr_onehook_context_share', action: 'dismiss' });
    fireEvent.click(dont);
    expect(certify).not.toHaveBeenCalled();
    expect(chatSpy).toHaveBeenCalledTimes(1);
  });
});
