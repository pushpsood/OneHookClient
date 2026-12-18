// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MrOneHookFeedback } from '../features/chat/MrOneHookFeedback';
import { submitChatFeedback } from '../api/external-sdk-clients';
import { parseMemberChatResponse, parseSessionDetail } from '../lib/mr-onehook-contract';

vi.mock('../api/external-sdk-clients', () => ({ submitChatFeedback: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('sends one tap, allows skipping and retrying details, and never silently changes the vote', async () => {
  const request = vi.mocked(submitChatFeedback);
  request.mockResolvedValueOnce({helpful:false,hasDetail:false,explainUntil:new Date(Date.now()+60000).toISOString()})
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce({helpful:false,hasDetail:true});
  render(<MrOneHookFeedback token="proof" />);
  const button = (name: string) => screen.getByRole('button', { name });
  fireEvent.click(button('Not helpful'));
  fireEvent.click(await screen.findByText('Add details'));
  fireEvent.click(button('Skip'));
  fireEvent.click(button('Not helpful'));
  expect(screen.queryByRole('button',{name:'Helpful'})).toBeNull();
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

it('restores only the original choice and a single-use deadline after a refresh', () => {
  const rating = {helpful:false,hasDetail:true,explainUntil:new Date(Date.now()+60000).toISOString()};
  const restored = parseSessionDetail({sessionId:'s',messages:['user','assistant'].map(role=>({
    role,content:'text',feedbackToken:'new-proof',rating:{...rating,detail:'never return this'},
  }))});
  expect(restored?.messages[0].rating).toBeUndefined();
  expect(restored?.messages[1].rating).toEqual({helpful:false,hasDetail:true});
  render(<MrOneHookFeedback token="new-proof" rating={restored!.messages[1].rating}/>);
  expect(screen.getByText('Details sent')).toBeTruthy();
  expect(screen.queryByText('Add details')).toBeNull();
  expect(screen.queryByRole('button',{name:'Helpful'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Not helpful'}));
  expect(submitChatFeedback).not.toHaveBeenCalled();
});

it('closes the form when the original server deadline expires, even while editing', () => {
  vi.useFakeTimers();
  try {
    render(<MrOneHookFeedback token="short" rating={{helpful:true,hasDetail:false,explainUntil:new Date(Date.now()+900).toISOString()}}/>);
    fireEvent.click(screen.getByText('Add details'));
    expect(screen.getByRole('textbox')).toBeTruthy();
    act(()=>vi.advanceTimersByTime(1050));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('Add details')).toBeNull();
    expect(submitChatFeedback).not.toHaveBeenCalled();
  } finally {vi.useRealTimers();}
});
