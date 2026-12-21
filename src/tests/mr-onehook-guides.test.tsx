// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MrOneHookActions, SuggestedReplies } from '../features/chat/MrOneHookActions';
import { useAppStore } from '../store/app-store';
import { SubscriptionTier, type UserStateSnapshot } from '../types';
import { uiInteractionFromTarget } from '../lib/analytics/uiTracking';

const button = (name: string) => screen.getByRole('button', { name });
const wait = () => act(() => { vi.advanceTimersByTime(500); });
function hold(target: HTMLElement) {
  fireEvent.pointerDown(target, { button: 0, clientX: 8, clientY: 8 });
  wait();
  fireEvent.pointerUp(target);
  fireEvent.click(target, { detail: 1 });
}
function close() {
  const dismiss = button('Got it');
  fireEvent.pointerDown(dismiss, { button: 0 });
  fireEvent.click(dismiss, { detail: 1 });
}

describe('local Mr OneHook guides', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState({ userState: { subscriptionTier: SubscriptionTier.INFINITY } as UserStateSnapshot });
    // jsdom lacks PointerEvent. Preserve button and coordinates on the pointer events.
    vi.stubGlobal('PointerEvent', MouseEvent);
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  });
  afterEach(() => { cleanup(); useAppStore.setState({ userState: null }); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('keeps recommendations in chat and never routes old responses to Discover', () => {
    const send = vi.fn();
    render(<SuggestedReplies personal send={send} last={{ role: 'assistant', content: '',
      nextStep: { kind: 'browse', topics: ['hiking'], expiresAt: '2099-01-01T00:00:00Z' } }} />);
    expect(screen.queryByText('Show profiles')).toBeNull();
    render(<MrOneHookActions personal send={send} />);
    fireEvent.click(button('Mr OneHook tools'));
    const action = button('Suggest matches');
    hold(action);
    expect(screen.getByRole('dialog', { name: 'Suggest matches' }).textContent).toContain('here in chat');
    expect(uiInteractionFromTarget(action)).toBeNull();
    close();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(action);
    expect(send).toHaveBeenCalledWith('Find a match');
  });

  it('cancels pending holds on scroll, motion, release, interruption and removal', () => {
    const { unmount } = render(<MrOneHookActions personal send={vi.fn()} />);
    const action = button('Mr OneHook tools');
    for (const cancel of [
      () => fireEvent.scroll(window), () => fireEvent.pointerMove(action, { clientX: 45, clientY: 0 }),
      () => fireEvent.pointerUp(action), () => fireEvent.pointerCancel(action), () => fireEvent.pointerLeave(action),
      () => fireEvent.blur(window), unmount,
    ]) {
      fireEvent.pointerDown(action, { button: 0, clientX: 0, clientY: 0 });
      cancel();
      wait();
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  });

  it('allows personal recommendations without web Discover access', () => {
    useAppStore.setState({ userState: null });
    const send = vi.fn();
    render(<MrOneHookActions personal send={send} />);
    fireEvent.click(button('Mr OneHook tools'));
    fireEvent.click(button('Find by interest'));
    fireEvent.click(button('Use my preferences'));
    expect(send).toHaveBeenCalledWith('Show my picks');
  });

  it('keeps the tools open and a draft intact when holding a submit button', () => {
    const send = vi.fn();
    render(<MrOneHookActions personal send={send} />);
    fireEvent.click(button('Mr OneHook tools'));
    fireEvent.click(button('Find by interest'));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'hiking' } });
    const preview = button('Find matches');
    hold(preview);
    close();
    expect(input.value).toBe('hiking');
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(preview);
    expect(send).toHaveBeenCalledWith('Find me someone who enjoys hiking');
  });

  it('supports keyboard and context menu explanations for refinements and new replies', () => {
    const send = vi.fn();
    render(<SuggestedReplies personal send={send} last={{ role: 'assistant', content: 'Choose',
      nextStep: { kind: 'refine', replies: ['Both', 'Just hiking', 'New reply'], expiresAt: '2099-01-01T00:00:00Z' } }} />);
    fireEvent.keyDown(button('Both'), { key: 'F1' });
    expect(screen.getByRole('dialog').textContent).toContain('add the new ones');
    close();
    fireEvent.contextMenu(button('Just hiking'));
    expect(screen.getByRole('dialog').textContent).toContain('only the new interests');
    close();
    hold(button('New reply'));
    expect(screen.getByRole('dialog').textContent).toContain('Send this reply');
    expect(send).not.toHaveBeenCalled();
  });
});
