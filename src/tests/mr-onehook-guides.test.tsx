// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BrowseInterests, DiscoverDecision, MrOneHookActions, SuggestedReplies } from '../features/chat/MrOneHookActions';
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
    // jsdom lacks PointerEvent. Preserve button and coordinates on the pointer events.
    vi.stubGlobal('PointerEvent', MouseEvent);
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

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
