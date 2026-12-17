// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MrOneHookFeedback } from '../features/chat/MrOneHookFeedback';
import { submitChatFeedback } from '../api/external-sdk-clients';
import { parseMemberChatResponse, parseSessionDetail } from '../lib/mr-onehook-contract';

vi.mock('../api/external-sdk-clients', () => ({ submitChatFeedback: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('sends one tap, allows skipping and retrying details, and never silently changes the vote', async () => {
  const request = vi.mocked(submitChatFeedback);
  request.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(undefined);
  render(<MrOneHookFeedback token="proof" />);
  const button = (name: string) => screen.getByRole('button', { name });
  fireEvent.click(button('Not helpful'));
  fireEvent.click(await screen.findByText('Add details'));
  fireEvent.click(button('Skip'));
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('proof', false, undefined);
  fireEvent.click(button('Add details'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Missed the city' } });
  fireEvent.click(button('Send details'));
  await screen.findByRole('alert');
  expect(button('Not helpful').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button('Send details'));
  await screen.findByText('Details sent');
  expect(request).toHaveBeenLastCalledWith('proof', false, 'Missed the city');
});

it('restores the rating proof only on an assistant turn', () => {
  const data = { feedbackToken: 'opaque', content: 'text' };
  expect(parseMemberChatResponse({ ...data, reply: 'text' }).feedbackToken).toBe('opaque');
  const restored = parseSessionDetail({ sessionId: 's', messages: [{ ...data, role: 'user' }, { ...data, role: 'assistant' }] });
  expect(restored?.messages.map(turn => turn.feedbackToken)).toEqual([undefined, 'opaque']);
});
