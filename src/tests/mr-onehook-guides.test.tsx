// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BrowseInterests, DiscoverDecision, MrOneHookActions, SuggestedReplies } from '../features/chat/MrOneHookActions';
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

  it('explains the three decisions without browsing, sending, leaking a code or counting a tap', () => {
    const send = vi.fn(), browse = vi.fn();
    render(<BrowseInterests.Provider value={browse}>
      <DiscoverDecision code="123ABC456D" topics={['hiking']} send={send} />
    </BrowseInterests.Provider>);
    for (const [label, phrase] of [
      ['Show profiles', 'just this once'], ['Save for Discover', 'future suggestions'], ['Cancel', 'Discard'],
    ]) {
      const action = button(label);
      hold(action);
      const guide = screen.getByRole('dialog', { name: label });
      expect(guide.textContent).toContain(phrase);
      expect(guide.textContent).not.toContain('123ABC456D');
      expect(uiInteractionFromTarget(action)).toBeNull();
      // The finger that opened the guide may lift directly over the new dismiss button.
      fireEvent.click(button('Got it'), { detail: 1 });
      expect(guide.isConnected).toBe(true);
      close();
      expect(document.activeElement).toBe(action);
    }
    expect(send).not.toHaveBeenCalled();
    expect(browse).not.toHaveBeenCalled();
    const show = button('Show profiles');
    fireEvent.pointerDown(show, { button: 0 });
    fireEvent.pointerUp(show);
    fireEvent.click(show, { detail: 1 });
    expect(browse).toHaveBeenCalledWith(['hiking']);
    expect(uiInteractionFromTarget(show)).toBeTruthy();
  });

  it('cancels pending holds on scroll, motion, release, interruption and removal', () => {
    const { unmount } = render(<DiscoverDecision code="123ABC456D" send={vi.fn()} />);
    const action = button('Confirm Discover');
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

  it('drops the interest form immediately when Infinity is lost, including the saved interest shortcut', () => {
    const send = vi.fn();
    render(<MrOneHookActions personal send={send} />);
    fireEvent.click(button('Mr OneHook tools'));
    fireEvent.click(button('Discover by interest'));
    expect(button('Preview saved interests')).toBeTruthy();
    act(() => useAppStore.setState({ userState: null }));
    expect(screen.queryByText('Preview saved interests')).toBeNull();
    expect(screen.queryByText('Preview preference')).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('removes only Discover shortcuts in mixed replies and fails closed even with a stale navigation callback', () => {
    useAppStore.setState({ userState: { subscriptionTier: SubscriptionTier.SUPER } as UserStateSnapshot });
    const send = vi.fn(), browse = vi.fn();
    const controls = (kind: string, replies: string[]) => <BrowseInterests.Provider value={browse}>
      <DiscoverDecision code="123ABC456D" topics={['hiking']} send={send} />
      <SuggestedReplies personal send={send} last={{ role: 'assistant', content: 'Try this',
        nextStep: { kind, topics: ['hiking'], replies, expiresAt: '2099-01-01T00:00:00Z' } }} />
    </BrowseInterests.Provider>;
    const { rerender } = render(controls('memory', ['Show my memory', 'Preview my saved interests for Discover']));
    expect(button('Show my memory')).toBeTruthy();
    expect(screen.queryByText('Preview my saved interests for Discover')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Review Discover preference' })).toBeNull();
    rerender(controls('review', ['Find a match', 'Is matching optional?']));
    expect(screen.queryByText('Find a match')).toBeNull();
    expect(button('Is matching optional?')).toBeTruthy();
    for (const kind of ['browse', 'interest', 'refine', 'discover']) {
      rerender(controls(kind, ['Both', 'Just hiking']));
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    }
    expect(send).not.toHaveBeenCalled();
    expect(browse).not.toHaveBeenCalled();
  });

  it('keeps the tools open and a draft intact when holding a submit button', () => {
    const send = vi.fn();
    render(<MrOneHookActions personal send={send} />);
    fireEvent.click(button('Mr OneHook tools'));
    fireEvent.click(button('Discover by interest'));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'hiking' } });
    const preview = button('Preview preference');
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
