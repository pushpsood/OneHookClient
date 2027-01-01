// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { brand } from '../lib/brand';
import { Introduction } from '../mr-onehook/Introduction';
import { ask } from '../mr-onehook/publicChat';

vi.mock('../mr-onehook/publicChat', () => ({ ask: vi.fn() }));
const button = (name: string) => screen.getByRole('button', { name });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Mr.OneHook introduction', () => {
  it('distinguishes the OneHook integration from the standalone version in development', () => {
    render(<Introduction />);
    const availability = screen.getByRole('link', { name: 'Available exclusively on OneHook' });
    expect(availability.getAttribute('href')).toBe('https://onehook.club/');
    expect(screen.getByText(/A standalone version is in development/).hidden).toBe(false);
  });

  it('cycles through all conversation ideas without a playback control', () => {
    vi.useFakeTimers();
    render(<Introduction />);
    expect(screen.queryByRole('button', { name: /conversation ideas/i })).toBeNull();
    const idea = () => document.querySelector('.ideas-list [aria-hidden="false"]')?.textContent;
    const advance = () =>
      act(() => {
        vi.advanceTimersByTime(3600);
      });
    const first = idea();
    expect(first).toMatch(/plan a weekend/);
    advance();
    expect(idea()).toMatch(/suggest/);
    advance();
    expect(idea()).toMatch(/talk through/);
    advance();
    expect(idea()).toMatch(/dating/);
    advance();
    expect(idea()).toMatch(/kinder/);
    advance();
    expect(idea()).toBe(first);
  });

  it('keeps the first idea still for visitors who prefer reduced motion', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(<Introduction />);
    act(() => {
      vi.advanceTimersByTime(7200);
    });
    expect(screen.getByText(/plan a weekend/).getAttribute('aria-hidden')).toBe('false');
  });

  it.each([false, true])('links both header brands and the copyright (pricing=%s)', (pricing) => {
    render(<Introduction pricing={pricing} />);
    const header = within(screen.getByRole('banner'));
    const mascot = header.getByRole('link', { name: 'Mr.OneHook' });
    const wordmark = header.getByRole('link', { name: 'OneHook' });
    expect(header.getAllByRole('link').slice(0, 2)).toEqual([mascot, wordmark]);
    expect(mascot.getAttribute('href')).toBe('/');
    expect(mascot.querySelector('img.header-mascot')?.getAttribute('src')).toBe('/hello.webp');
    expect(wordmark.textContent).toBe('ONEHOOK.');
    expect(wordmark.querySelector('img')?.getAttribute('src')).toBe(brand.light.compact);
    expect(wordmark.getAttribute('href')).toBe('https://onehook.club/');
    const footer = within(screen.getByRole('contentinfo'));
    expect(footer.getByRole('link', { name: '© OneHook' }).getAttribute('href')).toBe(
      'https://onehook.club/'
    );
  });

  it('pairs the two brands and links to the dedicated pricing page', () => {
    render(<Introduction />);
    const portrait = screen.getByRole('img', { name: 'Mr.OneHook waves hello' });
    expect(portrait.getAttribute('src')).toBe('/hello.webp');
    expect(portrait.classList.contains('header-mascot')).toBe(false);
    const marks = screen.getByRole('img', { name: 'OneHook × Mr.OneHook' }).querySelectorAll('img');
    expect(marks).toHaveLength(2);
    expect(marks[0].getAttribute('src')).toBe(brand.light.compact);
    expect(screen.getByRole('link', { name: 'Pricing' }).getAttribute('href')).toBe('/pricing');
  });

  it('shows both Mr.OneHook plans with a separate link for OneHook memberships', () => {
    render(<Introduction pricing />);
    expect(screen.getByRole('region', { name: 'Free' }).textContent).toContain('10 messages a day');
    const pro = screen.getByRole('region', { name: 'Pro' }).textContent;
    expect(pro).toContain('₹799 / month');
    expect(pro).toContain('₹5,999 / year');
    expect(pro).toContain('Save ₹3,589');
    expect(screen.getByText(/Pro is included with Infinity/)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Compare OneHook memberships' }).getAttribute('href')
    ).toBe('https://onehook.club/pricing');
    expect(screen.getByRole('link', { name: 'Meet Mr.OneHook' }).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('loads the film only when requested and removes it on close', () => {
    render(<Introduction />);
    expect(document.querySelector('iframe')).toBeNull();
    fireEvent.click(button('Watch intro'));
    expect(document.querySelector('iframe')?.src).toContain('youtube-nocookie.com/embed/');
    fireEvent.click(button('Close video'));
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('explains the public chat limit and links to registration above the conversation', async () => {
    vi.mocked(ask).mockResolvedValue('Here’s how to join.');
    render(<Introduction />);
    const question = screen.getByLabelText('Ask me about OneHook');
    fireEvent.change(question, { target: { value: 'How do I join?' } });
    fireEvent.submit(question.closest('form')!);
    const chat = within(screen.getByRole('dialog'));
    expect(chat.getByText(/OneHook questions only/)).toBeTruthy();
    const link = chat.getByRole('link', { name: /Sign in to OneHook/ });
    expect(link.textContent).toMatch(/dating companion.*complex relationships/);
    expect(link.getAttribute('href')).toBe('https://onehook.club/redeem');
    expect(chat.getByRole('log').previousElementSibling).toBe(link);
    await chat.findByText(/Here’s how to join/);
    expect(ask).toHaveBeenCalledWith(
      [{ role: 'user', content: 'How do I join?' }],
      expect.anything()
    );
    fireEvent.click(button('Close and clear chat'));
    expect(screen.queryByText(/OneHook questions only/)).toBeNull();
  });

  it('accepts a suggested question, retries only the failed turn and clears the chat', async () => {
    vi.mocked(ask)
      .mockResolvedValueOnce('First answer')
      .mockRejectedValueOnce({ $metadata: { httpStatusCode: 429 } })
      .mockResolvedValueOnce('Second answer');
    render(<Introduction />);
    fireEvent.click(button('What is OneHook?'));
    await screen.findByText('First answer');
    const input = screen.getByLabelText('Ask a follow-up');
    fireEvent.change(input, { target: { value: '  How do I join?  ' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.click(await screen.findByText('Retry'));
    await screen.findByText('Second answer');
    expect(vi.mocked(ask).mock.calls[2][0]).toEqual([
      { role: 'user', content: 'What is OneHook?' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'How do I join?' },
    ]);
    fireEvent.click(button('Close and clear chat'));
    expect(screen.queryByRole('log')).toBeNull();
    fireEvent.click(button('Are chats private?'));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(4));
    expect(vi.mocked(ask).mock.calls[3][0]).toEqual([
      { role: 'user', content: 'Are chats private?' },
    ]);
  });

  it('ignores blank text and cancels the pending request when dismissed', async () => {
    vi.mocked(ask).mockImplementation(() => new Promise(() => {}));
    render(<Introduction />);
    const input = screen.getByLabelText('Ask me about OneHook');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.submit(input.closest('form')!);
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(button('How do I match?'));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    fireEvent.click(button('Close and clear chat'));
    expect(vi.mocked(ask).mock.calls[0][1].aborted).toBe(true);
  });
});
