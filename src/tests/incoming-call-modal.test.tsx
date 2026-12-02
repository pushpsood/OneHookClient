// @vitest-environment jsdom
/**
 * The incoming-call ring modal in a DOM: focus starts on Decline ONCE per ring. The provider passes
 * fresh callbacks on every render, which used to re-run the focus effect and pull keyboard focus
 * back to Decline while the user was moving to Accept. Escape still declines, with the latest callback.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IncomingCallModal } from '../components/call/IncomingCallModal';

afterEach(cleanup);

function modal(onDecline: () => void) {
  return (
    <IncomingCallModal
      peerName="Asha"
      media="VIDEO"
      onAcceptVideo={() => undefined}
      onAcceptAudio={() => undefined}
      onDecline={onDecline}
    />
  );
}

describe('IncomingCallModal — focus', () => {
  it('focuses Decline on open and does not steal focus back on a parent re-render', () => {
    const { rerender } = render(modal(() => undefined));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Decline call' }));

    const accept = screen.getByRole('button', { name: 'Accept with video' });
    accept.focus();
    rerender(modal(() => undefined)); // a new onDecline, as CallProvider passes on every render

    expect(document.activeElement).toBe(accept);
  });

  it('Escape declines through the latest callback', () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { rerender } = render(modal(first));
    rerender(modal(latest));

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
  });
});
