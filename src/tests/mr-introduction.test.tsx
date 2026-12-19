// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('cycles through everyday ideas and dating, and can pause and resume', () => {
    vi.useFakeTimers();
    render(<Introduction />);
    const idea = () => document.querySelector('.ideas-list [aria-hidden="false"]')?.textContent;
    const advance = () =>
      act(() => {
        vi.advanceTimersByTime(3600);
      });
    const first = idea();
    expect(first).toMatch(/plan a weekend/);
    advance();
    expect(idea()).toMatch(/suggest/);
    fireEvent.click(button('Pause conversation ideas'));
    advance();
    expect(idea()).toMatch(/suggest/);
    fireEvent.click(button('Play conversation ideas'));
    advance();
    expect(idea()).toMatch(/talk through/);
    advance();
    expect(idea()).toMatch(/dating/);
    advance();
    expect(idea()).toMatch(/kinder/);
    advance();
    expect(idea()).toBe(first);
  });

  it('starts paused for visitors who prefer reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(<Introduction />);
    expect(button('Play conversation ideas')).toBeTruthy();
  });

  it('pairs the two brands and links to the dedicated pricing page', () => {
    render(<Introduction />);
    expect(
      screen.getByRole('img', { name: 'OneHook × Mr.OneHook' }).querySelectorAll('img')
    ).toHaveLength(2);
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
