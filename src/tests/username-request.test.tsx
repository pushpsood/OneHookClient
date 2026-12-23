// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StateApi, HOOK_REQUEST_SENT_CONFIRMATION } from '../api/state';
import { ToastProvider } from '../components/common/Toast';
import { AddByUsernameModal } from '../features/chat/AddByUsernameModal';

const outgoing = (toUsername: string, requestId = 'id-' + toUsername) => ({
  requestId,
  toUsername,
  createdAt: 1750000000,
  expiresAt: 0,
});
const conflict = { $metadata: { httpStatusCode: 409 }, code: 'HOOK_REQUEST_CHANGED' };

function mount() {
  const read = vi.spyOn(StateApi, 'listOutgoingRequests').mockResolvedValue({ requests: [] });
  const send = vi.spyOn(StateApi, 'sendHookRequest').mockResolvedValue(undefined);
  const withdraw = vi.spyOn(StateApi, 'cancelHookRequest').mockResolvedValue(undefined);
  const close = vi.fn();
  const sent = vi.fn();
  render(
    <ToastProvider>
      <AddByUsernameModal onClose={close} onSent={sent} onManageSent={vi.fn()} />
    </ToastProvider>
  );
  const submit = (handle: string) => {
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: handle } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  };
  return { read, send, withdraw, close, sent, submit };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('checks OUTGOING even on an initial send and sends only the username', async () => {
  const { read, send, submit } = mount();
  submit(' @Alex ');
  await screen.findByText(HOOK_REQUEST_SENT_CONFIRMATION);
  expect(read).toHaveBeenCalledOnce();
  expect(read.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
  expect(send.mock.calls).toEqual([['Alex']]);
});

it('treats the same username as an idempotent success without revealing delivery state', async () => {
  const { read, send, withdraw, submit } = mount();
  read.mockResolvedValue({ requests: [outgoing('Priya')] });
  submit('@prIYa');
  await screen.findByText(HOOK_REQUEST_SENT_CONFIRMATION);
  expect(send).not.toHaveBeenCalled();
  expect(withdraw).not.toHaveBeenCalled();
  expect(screen.queryByText('Replace request')).toBeNull();
});

it('cancels without mutation and checks the latest request again before asking to replace', async () => {
  const { read, send, withdraw, submit } = mount();
  read
    .mockResolvedValueOnce({ requests: [outgoing('Priya')] })
    .mockResolvedValueOnce({ requests: [outgoing('Riya')] });
  submit('Alex');
  await screen.findByText('@Priya');
  expect(screen.getByText('@Alex')).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Cancel'));
  expect(send).not.toHaveBeenCalled();
  submit('Alex');
  await screen.findByText('@Riya');
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Replace request'));
  await screen.findByText(HOOK_REQUEST_SENT_CONFIRMATION);
  expect(send.mock.calls).toEqual([['Alex', 'id-Riya']]);
  expect(withdraw).not.toHaveBeenCalled();
});

it('requires another explicit review if a device changes the request after confirmation', async () => {
  const { read, send, withdraw, submit } = mount();
  read
    .mockResolvedValueOnce({ requests: [outgoing('Priya')] })
    .mockResolvedValueOnce({ requests: [outgoing('Riya')] });
  send.mockRejectedValueOnce(conflict);
  submit('Alex');
  fireEvent.click(await screen.findByText('Replace request'));
  await screen.findByText(/Your last request changed/);
  expect(screen.getByText('@Riya')).toBeTruthy();
  expect(screen.getByText('@Alex')).toBeTruthy();
  expect(send.mock.calls).toEqual([['Alex', 'id-Priya']]);
  fireEvent.click(screen.getByText('Replace request'));
  await screen.findByText(HOOK_REQUEST_SENT_CONFIRMATION);
  expect(send.mock.calls).toEqual([
    ['Alex', 'id-Priya'],
    ['Alex', 'id-Riya'],
  ]);
  expect(withdraw).not.toHaveBeenCalled();
});

it('does not turn a stale replacement into an unconfirmed first send', async () => {
  const { read, send, submit } = mount();
  read.mockResolvedValueOnce({ requests: [outgoing('Priya')] });
  send.mockRejectedValueOnce(conflict);
  submit('Alex');
  fireEvent.click(await screen.findByText('Replace request'));
  await screen.findByText(/no current request/);
  expect(send).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('Send request'));
  await screen.findByText(HOOK_REQUEST_SENT_CONFIRMATION);
  expect(send.mock.calls).toEqual([['Alex', 'id-Priya'], ['Alex']]);
});

it('does not replace a request created between the first read and the send', async () => {
  const { read, send, submit } = mount();
  read
    .mockResolvedValueOnce({ requests: [] })
    .mockResolvedValueOnce({ requests: [outgoing('Priya')] });
  send.mockRejectedValueOnce(conflict);
  submit('Alex');
  await screen.findByText(/Your last request changed/);
  expect(screen.getByText('@Priya')).toBeTruthy();
  expect(send.mock.calls).toEqual([['Alex']]);
  fireEvent.click(screen.getByText('Cancel'));
  expect(send).toHaveBeenCalledOnce();
});

it('fails closed on unreadable or ambiguous old receipts', async () => {
  const { read, send, submit } = mount();
  read
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ requests: [outgoing('A'), outgoing('B')] });
  submit('Alex');
  await screen.findByText(/Couldn’t check/);
  submit('Alex');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await screen.findByText(/Couldn’t check/);
  expect(send).not.toHaveBeenCalled();
});
