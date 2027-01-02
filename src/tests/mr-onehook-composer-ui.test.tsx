// @vitest-environment jsdom
/**
 * The Mr OneHook composer and its file picker, rendered in a DOM (jsdom + Testing Library) with the
 * real chat hook (useMrOneHookChat) and the real attachment hook; only the network is faked (spies on
 * the generated `mrOneHookClient`) and heic2any is mocked (it needs a browser Worker).
 *
 *   - Pro: attach a file -> upload -> "Ready" chip; remove it; send with files and NO text
 *     (`message: ""` + `attachmentIds`, the turn reads "Please look at the attached files.");
 *   - empty text with no files keeps Send disabled;
 *   - HEIC: converted to JPEG before upload, or uploaded as is when conversion fails;
 *   - Free: files can be selected, nothing uploads, the button reads "Get Mr OneHook Pro" and opens Pro;
 *   - each control reports the catalog id it describes (resolved as the delegated click listener does),
 *     including the Mr OneHook chat header's Pro button and Settings' "Get / Manage Mr OneHook Pro".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AttachmentKind, AttachmentStatus, MrOneHookPlan } from 'onehook-mr-onehook-client';
import { ProfileApi } from '../api/profile';
import { mrOneHookClient } from '../api/external-sdk-clients';
import { MrOneHookReply } from '../features/chat/MrOneHookActions';
import { sdkClient } from '../api/sdk-client';
import { MrOneHookChatBody, MrOneHookConversation } from '../features/chat/ChatView';
import { SettingsView } from '../features/settings/SettingsView';
import { SubscriptionTier, type UserProfile, type UserStateSnapshot } from '../types';
import { useAppStore } from '../store/app-store';
import { AskMrOneHookButton } from '../components/chat/MrOneHookAttachments';
import { ToastProvider } from '../components/common/Toast';
import { useMrOneHookChat } from '../lib/mr-onehook';
import { CHAT_WALLPAPERS } from '../lib/chat-appearance';
import { FREE_PLAN_FALLBACK_LIMITS, type MrOneHookPlanContext } from '../lib/mr-onehook-pro';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';
import { ATTACHMENTS_ONLY_TURN_TEXT } from '../lib/mr-onehook-contract';
import { openMrOneHookPro, useMrOneHookProStore } from '../store/mr-onehook-pro-store';
import { trackUi } from '../lib/analytics/analytics';

const heic2anyMock = vi.hoisted(() => vi.fn());
vi.mock('heic2any', () => ({ default: heic2anyMock }));

vi.mock('../api/external-sdk-clients', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/external-sdk-clients')>()),
  fetchIdToken: vi.fn(async () => 'test-token'),
}));

vi.mock('../store/mr-onehook-pro-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../store/mr-onehook-pro-store')>()),
  openMrOneHookPro: vi.fn(),
}));

// Settings' other cards read the network; they are not under test here.
vi.mock('../components/profile/AppearanceCard', () => ({ AppearanceCard: () => null }));
vi.mock('../components/profile/AccountSettingsCard', () => ({ AccountSettingsCard: () => null }));
vi.mock('../components/profile/DeviceManagementCard', () => ({ DeviceManagementCard: () => null }));
vi.mock('../components/profile/SignOutOthersCard', () => ({ SignOutOthersCard: () => null }));
vi.mock('../components/profile/SetPasswordCard', () => ({ SetPasswordCard: () => null }));
vi.mock('../features/settings/MatchingSettingsCard', () => ({ MatchingSettingsCard: () => null }));
vi.mock('../features/settings/MatchingTabToggleCard', () => ({ MatchingTabToggleCard: () => null }));

vi.mock('../lib/analytics/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/analytics/analytics')>()),
  trackUi: vi.fn(),
  trackScreenView: vi.fn(),
}));

const MiB = 1024 * 1024;
const proLimits = {
  maxSessions: 3,
  attachmentsAllowed: true,
  maxAttachmentBytes: 5 * MiB,
  maxAttachmentsPerMessage: 3,
};
const PRO: MrOneHookPlanContext = { plan: MrOneHookPlan.PRO, limits: proLimits, proVisible: true };
const FREE: MrOneHookPlanContext = {
  plan: MrOneHookPlan.FREE,
  limits: FREE_PLAN_FALLBACK_LIMITS,
  proVisible: true,
};

function Harness({ pro, userId = '' }: { pro: MrOneHookPlanContext; userId?: string }) {
  // userId '' : no saved chats (no session list calls); every turn goes through ProductConnectionChat.
  const chat = useMrOneHookChat({ userId, scope: { type: 'product' } });
  return (
    <MrOneHookChatBody chat={chat} wallpaper={CHAT_WALLPAPERS[0]} pro={pro} scopeType="product" />
  );
}

const renderComposer = (pro: MrOneHookPlanContext = PRO) =>
  render(
    <ToastProvider>
      <Harness pro={pro} />
    </ToastProvider>
  );

/** The send button: the last button in the message field's row (after the paperclip). */
const sendButton = () => {
  const row = screen.getByRole('textbox', { name: 'Message' }).parentElement!;
  const buttons = row.querySelectorAll('button');
  return buttons[buttons.length - 1] as HTMLButtonElement;
};

function pick(files: File[]) {
  const input = screen.getByTestId('mr-onehook-file-input') as HTMLInputElement;
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  fireEvent.change(input);
}

const fileOf = (name: string, type: string, size = 64) =>
  new File([new Uint8Array(size)], name, { type });

let uploadSpy: ReturnType<typeof vi.spyOn>;
let chatSpy: ReturnType<typeof vi.spyOn>;
let contentSpy: ReturnType<typeof vi.spyOn>;
let uploads: Array<{ contentType: string; fileName: string; size: number }>;

beforeAll(() => {
  // jsdom has no layout: the transcript scrolls itself into view after each message.
  Element.prototype.scrollIntoView = vi.fn();
  // jsdom's Blob has no arrayBuffer() (browsers do); the upload reads the bytes with it.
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
  heic2anyMock.mockReset();
  vi.mocked(openMrOneHookPro).mockClear();
  vi.mocked(trackUi).mockClear();
  uploads = [];
  let n = 0;
  uploadSpy = vi.spyOn(mrOneHookClient, 'uploadChatAttachment').mockImplementation((async (input: {
    body: Uint8Array;
    contentType: string;
    fileName: string;
  }) => {
    n += 1;
    uploads.push({ contentType: input.contentType, fileName: input.fileName, size: input.body.byteLength });
    return {
      $metadata: {},
      attachment: {
        attachmentId: `att-${n}`,
        status: AttachmentStatus.READY,
        kind: input.contentType.startsWith('image/') ? AttachmentKind.IMAGE : AttachmentKind.DOCUMENT,
      },
    };
  }) as never);
  chatSpy = vi.spyOn(mrOneHookClient, 'productConnectionChat').mockImplementation((async () => ({
    $metadata: {},
    reply: 'It is a boarding pass for Delhi.',
    mood: 'Happy',
    needsMoreContext: false,
    plan: MrOneHookPlan.PRO,
  })) as never);
  contentSpy = vi.spyOn(mrOneHookClient, 'getChatAttachmentContent').mockImplementation((async () => ({
    $metadata: {},
    body: new Uint8Array([1, 2, 3]),
    contentType: 'application/pdf',
  })) as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('keeps the latest reply in view on resize unless the reader has scrolled up', () => {
  const resize = new Map<Element, () => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private check: () => void) {}
    observe(node: Element) { resize.set(node, this.check); }
    disconnect() {}
  });
  try {
    renderComposer();
    const log = screen.getByRole('log', { name: 'Mr OneHook conversation' });
    let height = 420;
    Object.defineProperties(log, {
      clientHeight: { get: () => height },
      scrollHeight: { value: 900 },
    });
    const reflow = resize.get(log)!;
    reflow();
    log.scrollTop = 480;
    height = 260;
    reflow();
    expect(log.scrollTop).toBeGreaterThanOrEqual(640);
    log.scrollTop = 80;
    height = 340;
    reflow();
    expect(log.scrollTop).toBe(80);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps the floating controls outside the scrolling transcript and leaves the bubbles intact', async () => {
  renderComposer();
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'What is this?' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  const reply = await screen.findByText('It is a boarding pass for Delhi.');
  const log = screen.getByRole('log', { name: 'Mr OneHook conversation' });
  const header = screen.getByRole('tablist').closest('.mr-chat-header');
  expect(header).toBeTruthy();
  expect(header?.parentElement).toBe(log.parentElement);
  expect(log.classList.contains('mr-chat-log')).toBe(true);
  expect(log.contains(reply)).toBe(true);

  const lines = vi.spyOn(reply, 'getClientRects');
  fireEvent.scroll(log, { target: { scrollTop: 153 } });
  expect(log.scrollTop).toBe(153);
  expect(lines).not.toHaveBeenCalled();
  expect(reply.parentElement!.style.clipPath).toBe('');
});

describe('Pro: attach, remove and send files', () => {
  it('the paperclip opens the picker and reports chat.mr_onehook_attach_open', () => {
    renderComposer();
    const attach = screen.getByRole('button', { name: 'Attach files for Mr OneHook' });
    expect(uiInteractionFromTarget(attach)).toEqual({ elementId: 'chat.mr_onehook_attach_open', action: 'tap' });
    const input = screen.getByTestId('mr-onehook-file-input') as HTMLInputElement;
    const click = vi.spyOn(input, 'click').mockImplementation(() => {});
    fireEvent.click(attach);
    expect(click).toHaveBeenCalled();
    // Closing the picker without choosing is the element's `dismiss`.
    fireEvent(input, new Event('cancel'));
    expect(trackUi).toHaveBeenCalledWith('chat.mr_onehook_attach_open', { action: 'dismiss' });
  });

  it('an attached file uploads, shows "Ready", and can be removed', async () => {
    renderComposer();
    pick([fileOf('ticket.pdf', 'application/pdf')]);
    const chips = await screen.findByTestId('mr-onehook-attachment-chips');
    expect(chips.textContent).toContain('ticket.pdf');
    await waitFor(() => expect(chips.querySelector('li')!.getAttribute('data-status')).toBe('ready'));
    expect(chips.textContent).toContain('Ready');
    expect(uploads).toEqual([{ contentType: 'application/pdf', fileName: 'ticket.pdf', size: 64 }]);

    const remove = screen.getByRole('button', { name: 'Remove ticket.pdf' });
    expect(uiInteractionFromTarget(remove)).toEqual({ elementId: 'chat.mr_onehook_attachment_remove', action: 'tap' });
    fireEvent.click(remove);
    expect(screen.queryByTestId('mr-onehook-attachment-chips')).toBeNull();
    // Nothing left to send.
    expect(sendButton().disabled).toBe(true);
  });

  it('keeps a multiline draft until Enter, including while composing text', async () => {
    renderComposer();
    const field = screen.getByRole('textbox', { name: 'Message' });
    expect(field.tagName).toBe('TEXTAREA');
    fireEvent.change(field, { target: { value: 'Hi!\nCan we plan a walk?' } });
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(chatSpy).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }); });
    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(chatSpy.mock.calls[0][0]).toMatchObject({ message: 'Hi!\nCan we plan a walk?' });
  });

  it('with no files and no text, Send stays disabled', () => {
    renderComposer();
    expect(sendButton().textContent).toBe('Send');
    expect(sendButton().disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: '   ' } });
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(sendButton());
    expect(chatSpy).not.toHaveBeenCalled();
  });

  it('a READY file is enough: Send is enabled with empty text and sends message "" with attachmentIds', async () => {
    renderComposer();
    pick([fileOf('ticket.pdf', 'application/pdf')]);
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveProperty('value', '');
    expect(uiInteractionFromTarget(sendButton())).toMatchObject({ elementId: 'chat.send_button' });

    await act(async () => {
      fireEvent.click(sendButton());
    });
    expect(chatSpy).toHaveBeenCalledTimes(1);
    const body = chatSpy.mock.calls[0][0] as { message: string; attachmentIds?: string[] };
    expect(body.message).toBe('');
    expect(body.attachmentIds).toEqual(['att-1']);
    // The turn reads as the server saves it, with its file; the chips are cleared.
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(screen.getByText(ATTACHMENTS_ONLY_TURN_TEXT)).toBeTruthy();
    expect(screen.queryByTestId('mr-onehook-attachment-chips')).toBeNull();

    // The sent file opens (GetChatAttachmentContent) and reports chat.mr_onehook_attachment_open.
    const sent = screen.getByTestId('mr-onehook-sent-attachments').querySelector('button')!;
    expect(uiInteractionFromTarget(sent)).toEqual({ elementId: 'chat.mr_onehook_attachment_open', action: 'tap' });
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await act(async () => {
      fireEvent.click(sent);
    });
    expect(contentSpy).toHaveBeenCalledWith({ attachmentId: 'att-1' });
  });

  it('text with files sends both', async () => {
    renderComposer();
    pick([fileOf('menu.pdf', 'application/pdf')]);
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'What should I order?' } });
    await act(async () => {
      fireEvent.click(sendButton());
    });
    expect(chatSpy.mock.calls[0][0]).toMatchObject({ message: 'What should I order?', attachmentIds: ['att-1'] });
  });
});

describe('HEIC photos', () => {
  it('are converted to JPEG before upload', async () => {
    const jpeg = new Blob([new Uint8Array(32)], { type: 'image/jpeg' });
    heic2anyMock.mockResolvedValue(jpeg);
    renderComposer();
    pick([fileOf('IMG_0042.HEIC', '')]);
    const chips = await screen.findByTestId('mr-onehook-attachment-chips');
    expect(chips.textContent).toContain('IMG_0042.jpg');
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(heic2anyMock).toHaveBeenCalledWith(expect.objectContaining({ toType: 'image/jpeg' }));
    expect(uploads[0]).toEqual({ contentType: 'image/jpeg', fileName: 'IMG_0042.jpg', size: 32 });
  });

  it('upload the original file when conversion fails', async () => {
    heic2anyMock.mockImplementation(() => Promise.reject(new Error('ERR_LIBHEIF')));
    renderComposer();
    pick([fileOf('IMG_0043.heic', 'image/heic', 48)]);
    const chips = await screen.findByTestId('mr-onehook-attachment-chips');
    expect(chips.textContent).toContain('IMG_0043.heic');
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]).toEqual({ contentType: 'image/heic', fileName: 'IMG_0043.heic', size: 48 });
  });

  it('a converted JPEG over 5 MB is refused like any other large file', async () => {
    const big = new Blob([new Uint8Array(8)], { type: 'image/jpeg' });
    Object.defineProperty(big, 'size', { value: 5 * MiB + 1 });
    heic2anyMock.mockResolvedValue(big);
    renderComposer();
    pick([fileOf('IMG_0044.HEIC', 'image/heic')]);
    expect(await screen.findByText('IMG_0044.jpg is over 5 MB.')).toBeTruthy();
    expect(screen.queryByTestId('mr-onehook-attachment-chips')).toBeNull();
    expect(uploadSpy).not.toHaveBeenCalled();
  });
});

describe('Free plan', () => {
  it('selects files without uploading; the button reads "Get Mr OneHook Pro" and opens the Pro screen', async () => {
    renderComposer(FREE);
    pick([fileOf('ticket.pdf', 'application/pdf')]);
    const chips = await screen.findByTestId('mr-onehook-attachment-chips');
    expect(chips.textContent).toContain('Selected');
    const button = sendButton();
    expect(button.textContent).toBe('Get Mr OneHook Pro');
    expect(button.disabled).toBe(false);
    expect(uiInteractionFromTarget(button)).toEqual({
      elementId: 'chat.mr_onehook_get_pro',
      action: 'tap',
      value: 'composer',
    });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(openMrOneHookPro).toHaveBeenCalledTimes(1);
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(chatSpy).not.toHaveBeenCalled();
  });
});

describe('"Ask Mr OneHook" for files selected in a match chat', () => {
  it('Ask: chat.select_ask_mr_onehook; Pro required: chat.mr_onehook_get_pro = ask_from_chat', () => {
    const onClick = vi.fn();
    render(<AskMrOneHookButton proRequired={false} selectedCount={2} onClick={onClick} />);
    const ask = screen.getByRole('button', { name: 'Ask Mr OneHook' });
    expect(uiInteractionFromTarget(ask)).toEqual({ elementId: 'chat.select_ask_mr_onehook', action: 'tap' });
    fireEvent.click(ask);
    expect(onClick).toHaveBeenCalledTimes(1);
    cleanup();
    render(<AskMrOneHookButton proRequired selectedCount={1} onClick={onClick} />);
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: 'Get Mr OneHook Pro' }))).toEqual({
      elementId: 'chat.mr_onehook_get_pro',
      action: 'tap',
      value: 'ask_from_chat',
    });
  });
});

describe('Mr OneHook Pro entry points report their catalog id', () => {
  const member = { id: '' } as UserProfile;

  it('the Mr OneHook chat header: chat.mr_onehook_get_pro = header (Free and Pro)', () => {
    render(
      <ToastProvider>
        <MrOneHookConversation
          currentUser={member}
          wallpaper={CHAT_WALLPAPERS[0]}
          matches={[]}
          pro={FREE}
          handoff={null}
          onHandoffTaken={() => undefined}
        />
      </ToastProvider>
    );
    const getPro = screen.getByRole('button', { name: 'Get Mr OneHook Pro' });
    expect(uiInteractionFromTarget(getPro)).toEqual({ elementId: 'chat.mr_onehook_get_pro', action: 'tap', value: 'header' });
    fireEvent.click(getPro);
    expect(openMrOneHookPro).toHaveBeenCalledTimes(1);
    cleanup();

    render(
      <ToastProvider>
        <MrOneHookConversation
          currentUser={member}
          wallpaper={CHAT_WALLPAPERS[0]}
          matches={[]}
          pro={PRO}
          handoff={null}
          onHandoffTaken={() => undefined}
        />
      </ToastProvider>
    );
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: 'Mr OneHook Pro' }))).toEqual({
      elementId: 'chat.mr_onehook_get_pro',
      action: 'tap',
      value: 'header',
    });
  });

  it('Settings: "Get / Manage Mr OneHook Pro" reports profile.mr_onehook_pro_open', () => {
    const status = (plan: MrOneHookPlan) => ({
      plan,
      source: plan === MrOneHookPlan.PRO ? 'MEMBERSHIP' : 'NONE',
      canPurchase: plan !== MrOneHookPlan.PRO,
      offers: [],
      limits: plan === MrOneHookPlan.PRO ? proLimits : FREE_PLAN_FALLBACK_LIMITS,
      notices: [],
    });
    useMrOneHookProStore.setState({ status: status(MrOneHookPlan.FREE) as never, availability: 'ready' });
    render(<SettingsView user={member} initialSection="mr_onehook" />);
    const get = screen.getByRole('button', { name: 'Get Mr OneHook Pro' });
    expect(uiInteractionFromTarget(get)).toEqual({ elementId: 'profile.mr_onehook_pro_open', action: 'tap' });
    fireEvent.click(get);
    expect(openMrOneHookPro).toHaveBeenCalledTimes(1);
    cleanup();

    useMrOneHookProStore.setState({ status: status(MrOneHookPlan.PRO) as never, availability: 'ready' });
    render(<SettingsView user={member} initialSection="mr_onehook" />);
    expect(uiInteractionFromTarget(screen.getByRole('button', { name: 'Manage Mr OneHook Pro' }))).toEqual({
      elementId: 'profile.mr_onehook_pro_open',
      action: 'tap',
    });
    useMrOneHookProStore.setState({ status: null, availability: 'unknown' });
  });
});

function membership(tier?: SubscriptionTier) {
  act(() => useAppStore.setState({ userState: tier ? { subscriptionTier: tier } as UserStateSnapshot : null }));
}

describe('Mr OneHook shortcuts', () => {
  afterEach(() => membership());
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  });
  it.each([SubscriptionTier.MUST, SubscriptionTier.SUPER, undefined])(
    'sends recommendations to chat without a web Discover gate for %s', async tier => {
      membership(tier);
      renderComposer(PRO);
      fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
      expect(screen.queryByText('Review Discover')).toBeNull();
      fireEvent.click(screen.getByText('Suggest matches'));
      await screen.findByText('It is a boarding pass for Delhi.');
      expect(chatSpy.mock.calls[0][0]).toMatchObject({ message: 'Find a match' });
      expect(openMrOneHookPro).not.toHaveBeenCalled();
    }
  );

  it('opens the existing matching preview only after a tap and reports the receipt on the next turn', async () => {
    const thumbnail = vi.spyOn(ProfileApi, 'getDownloadUrl').mockResolvedValue({
      downloadUrl: 'https://images.example.test/thumbnail', expiresInSeconds: 60,
    });
    const open = vi.spyOn(ProfileApi, 'getMatching').mockResolvedValue({ displayName: 'Jo', bio: 'I paint landscapes.' } as never);
    const receipt = crypto.randomUUID();
    const claims = btoa(JSON.stringify({ aud: 'profile.matching', tgt: ['target'], exp: Date.now() / 1000 + 120 }));
    chatSpy.mockResolvedValueOnce({
      reply: 'A suggestion', mood: 'Happy', plan: MrOneHookPlan.PRO,
      nextStep: { kind: 'matches', expiresAt: new Date(Date.now() + 60000).toISOString(),
        viewPass: 'header.' + claims + '.test', profiles: [{ userId: 'target', displayName: 'Jo', reason: 'Enjoys art.', photoKey: 'media/target/chat/main', receipt }] },
    } as never);
    renderComposer(PRO);
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Suggest matches' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const card = await screen.findByRole('button', { name: 'View profile for Jo' });
    await waitFor(() => expect(card.querySelector('img')?.src).toBe('https://images.example.test/thumbnail'));
    expect(thumbnail).toHaveBeenCalledWith('media/target/chat/main', 'THUMBNAIL', 'header.' + claims + '.test');
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(card.querySelector('img')!);
    await screen.findByText('I paint landscapes.');
    expect(screen.queryByRole('button', { name: /to like|rose|^pass$/i })).toBeNull();
    expect(screen.queryByText(/to like, comment|discover/i)).toBeNull();
    expect(open).toHaveBeenCalledWith('target');
    fireEvent.click(screen.getByLabelText('Close profile'));
    fireEvent.change(input, { target: { value: 'More' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(chatSpy.mock.calls[1][0]).toMatchObject({ recommendationEvents: [receipt + '.open'] });
    open.mockRestore();
    thumbnail.mockRestore();
  });

  it('keeps the initial when a picture is missing, inaccessible or belongs to a different member', async () => {
    const thumbnail = vi.spyOn(ProfileApi, 'getDownloadUrl').mockRejectedValue(new Error('Removed'));
    const claims = btoa(JSON.stringify({ aud: 'profile.matching', tgt: ['0','1','2'], exp: Date.now() / 1000 + 120 }));
    chatSpy.mockResolvedValueOnce({
      reply: 'Suggestions', mood: 'Happy', plan: MrOneHookPlan.PRO,
      nextStep: { kind: 'matches', expiresAt: new Date(Date.now() + 60000).toISOString(),
        viewPass: 'header.' + claims + '.test',
        profiles: ['media/0/matching/main', undefined, 'media/0/chat/other'].map((photoKey, i) => ({
          userId: String(i), displayName: 'River ' + i, receipt: String(i), reason: 'Enjoys art.', photoKey,
        })) },
    } as never);
    renderComposer(PRO);
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Find a match' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const cards = await screen.findAllByRole('button', { name: /View profile for River/ });
    await waitFor(() => expect(thumbnail).toHaveBeenCalledTimes(1));
    expect(cards).toHaveLength(3);
    for (const card of cards) expect(card.querySelector('[aria-hidden]')?.textContent).toBe('R');
    thumbnail.mockRestore();
  });

  it('renders only five cards, discloses a different preference and batches skips with the next turn', async () => {
    membership(SubscriptionTier.MUST);
    const receipt = '823937aa-c263-4c9c-8092-22f937fce57f';
    chatSpy.mockResolvedValueOnce({
      reply: 'Your matches', mood: 'Happy', plan: MrOneHookPlan.PRO,
      nextStep: { kind: 'matches', expiresAt: new Date(Date.now() + 60000).toISOString(), viewPass: 'preview',
        profiles: Array.from({ length: 6 }, (_, i) => ({ userId: String(i), displayName: 'Candidate ' + i,
          receipt: i ? 'card' + i : receipt, reason: 'Enjoys hiking.', ...(i === 0 && { difference: 'Outside your height range.' }) })) },
    } as never);
    renderComposer(PRO);
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Find me someone who enjoys hiking' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('Outside your height range.');
    expect(screen.getAllByText('View profile')).toHaveLength(5);
    expect(screen.queryByText('Candidate 5')).toBeNull();
    fireEvent.click(screen.getAllByText('Skip')[0]);
    expect(chatSpy).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: 'More' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(chatSpy.mock.calls[1][0]).toMatchObject({ recommendationEvents: [receipt + '.skip'] });
  });

  it('sends a date request only after a city is chosen and stays out of a draft', async () => {
    renderComposer();
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'My own question' } });
    expect(screen.queryByLabelText('Mr OneHook tools')).toBeNull();
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Plan a date'));
    fireEvent.change(screen.getByLabelText('City or town'), { target: { value: 'Kyoto, Japan' } });
    fireEvent.change(screen.getByLabelText('Time and preferences'), { target: { value: 'quiet art tomorrow' } });
    expect(chatSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Plan here'));
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(chatSpy.mock.calls[0][0]).toMatchObject({ message: 'Plan a date in Kyoto, Japan with quiet art tomorrow' });
  });

  it('updates saved tabs from the reply without reloading every session', async () => {
    const sessions = vi.spyOn(mrOneHookClient, 'listChatSessions').mockResolvedValue({ sessions: [], $metadata: {} } as never);
    chatSpy.mockResolvedValueOnce({
      reply: 'What happened this week?', mood: 'Neutral',
      session: { sessionId: 'example', updatedAt: '2026-12-16T10:15:00Z', expiresAt: '2026-12-17T10:15:00Z', messageCount: 2 },
      nextStep: { kind: 'checkIn', expiresAt: new Date(Date.now() + 60_000).toISOString(), replies: ['Help me get started'] },
      $metadata: {},
    } as never);
    render(<ToastProvider><Harness pro={PRO} userId="qa" /></ToastProvider>);
    await waitFor(() => expect(sessions).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Weekly check-in'));
    await screen.findByText('Help me get started');
    expect(sessions).toHaveBeenCalledTimes(1);
  });

  it('replays the identical saved turn once when the response is lost', async () => {
    membership(SubscriptionTier.INFINITY);
    const sessions = vi.spyOn(mrOneHookClient, 'listChatSessions').mockResolvedValue({ sessions: [], $metadata: {} } as never);
    chatSpy.mockRejectedValueOnce(new TypeError('Network interrupted') as never);
    render(<ToastProvider><Harness pro={PRO} userId="member" /></ToastProvider>);
    await waitFor(() => expect(sessions).toHaveBeenCalled());
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Find by interest'));
    fireEvent.click(screen.getByText('Use my preferences'));
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect(chatSpy.mock.calls[0][0]).toMatchObject({
      idempotencyKey: expect.stringMatching(/^[a-f0-9-]{36}$/), message: 'Show my picks',
    });
    expect(chatSpy.mock.calls[1][0]).toEqual(chatSpy.mock.calls[0][0]);
  });

  it('lets the member edit a lookup, and never passes date details to place search', async () => {
    // The SDK also declares a callback overload. The hook always uses the promise form.
    const lookup = vi.spyOn(sdkClient, 'searchPlaces').mockResolvedValue({
      places: [{ label: 'Kyoto, Japan, Japan', placeId: 'place' }], $metadata: {},
    } as never);
    renderComposer();
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Plan a date'));
    const input = screen.getByLabelText('City or town');
    fireEvent.change(input, { target: { value: 'Kyoto' } });
    fireEvent.change(screen.getByLabelText('Time and preferences'), { target: { value: 'quiet art tomorrow' } });
    fireEvent.click(await screen.findByText('Kyoto, Japan'));
    expect(input).toHaveProperty('value', 'Kyoto, Japan');
    expect(lookup.mock.calls).toEqual([[{ q: 'Kyoto', lang: navigator.language }]]);
    expect(chatSpy).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Nara, Japan' } });
    fireEvent.click(screen.getByText('Plan here'));
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(chatSpy.mock.calls[0][0]).toMatchObject({ message: 'Plan a date in Nara, Japan with quiet art tomorrow' });
  });

  it('turns attributed planner links into compact citations and leaves unrelated text inert', () => {
    const credit = '\n\nGeoNames · https://www.geonames.org/123\nAdapted from MET Norway · updated 16 Dec, 15:00 local time\nhttps://api.met.no/weatherapi/locationforecast/2.0/compact?lat=35.0211&lon=135.7538\nCC BY 4.0 · https://creativecommons.org/licenses/by/4.0/';
    const { rerender } = render(<MrOneHookReply text={'Kyoto' + credit} />);
    expect(screen.getAllByRole('link')).toHaveLength(3);
    expect(screen.getByText('MET Norway').getAttribute('referrerpolicy')).toBe('no-referrer');
    rerender(<MrOneHookReply text={credit.replace('api.met.no', 'untrusted.example')} />);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('opens memberships or chat Pro from a typed refusal without another chat request', async () => {
    chatSpy.mockResolvedValueOnce({
      reply: 'Your current membership doesn’t include this Discover update.', mood: 'Neutral',
      matchSuggestion: { status: 'PREMIUM_REQUIRED', reasoning: '' }, plan: MrOneHookPlan.FREE,
    } as never);
    membership(SubscriptionTier.INFINITY);
    renderComposer(PRO);
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Suggest matches'));
    const compare = await screen.findByRole('button', { name: 'Compare memberships' });
    expect(screen.getByText(/Saving interests requires Super or Infinity/)).toBeTruthy();
    expect(screen.queryByText(/Upgrade to Super to have/)).toBeNull();
    fireEvent.click(compare);
    expect(screen.getByText('OneHook Plans')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Close membership comparison'));
    const options = screen.getByRole('group', { name: 'OneHook plan options' });
    fireEvent.click(within(options).getByRole('button', { name: 'Mr OneHook Pro' }));
    expect(openMrOneHookPro).toHaveBeenCalledTimes(1);
    expect(chatSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps a legacy text-only interest preview in the chat', async () => {
    chatSpy.mockResolvedValueOnce({
      reply: 'You mentioned hiking. Replace your current Discover preference with this one? Nothing has changed yet.\n\nReply “Confirm 123ABC456D” or “Cancel 123ABC456D” in this chat within five minutes.',
      mood: 'Neutral', plan: MrOneHookPlan.FREE,
    } as never);
    renderComposer();
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Suggest matches'));
    await screen.findByText('Ask for fresh matches here in chat.');
    expect(screen.queryByText(/Discover|123ABC456D/)).toBeNull();
    expect(chatSpy).toHaveBeenCalledTimes(1);
  });

  it('retires old browse actions without opening a screen or showing an upgrade', async () => {
    chatSpy.mockResolvedValueOnce({
      reply: 'Browse once without saving.', mood: 'Neutral', plan: MrOneHookPlan.FREE,
      nextStep: { kind: 'browse', topics: ['hiking'], expiresAt: new Date(Date.now() + 60_000).toISOString() },
    } as never);
    renderComposer({ ...FREE, proVisible: false });
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'Hiking' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('Ask for fresh matches here in chat.');
    expect(screen.queryByRole('button', { name: 'Mr OneHook Pro' })).toBeNull();
    expect(screen.queryByText('Show profiles')).toBeNull();
  });

  it('sends an interest as a chat request without a preference write', async () => {
    renderComposer();
    fireEvent.click(screen.getByLabelText('Mr OneHook tools'));
    fireEvent.click(screen.getByText('Find by interest'));
    fireEvent.change(screen.getByLabelText('What would you like to share?'), { target: { value: 'hiking' } });
    fireEvent.click(screen.getByText('Find matches'));
    await screen.findByText('It is a boarding pass for Delhi.');
    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(chatSpy.mock.calls[0][0]).toMatchObject({ message: 'Find me someone who enjoys hiking' });
    expect(screen.queryByText('Confirm Discover')).toBeNull();
  });
});
