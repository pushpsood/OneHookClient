import { useEffect, useRef, useState } from 'react';
import { usePageVisible } from '../../hooks/use-page-visible';
import { secondsRemaining, useMatching } from './controls';

function countdown(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

export function CommitmentBanner({
  matchId,
  peerName,
  visible,
}: {
  matchId: string;
  peerName: string;
  visible: boolean;
}) {
  const { controls, act, refresh, failed } = useMatching();
  const foreground = usePageVisible();
  const commitment = controls?.commitment;
  const current = commitment?.matchId === matchId && controls?.activeMatchId === matchId;
  const waiting = current && commitment?.outcome === 'WAITING';
  const [now, setNow] = useState(Date.now);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const opened = useRef<string | undefined>(undefined);
  const remaining = controls ? secondsRemaining(controls, now) : 0;
  useEffect(() => {
    if (!waiting || !foreground) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waiting, foreground]);
  useEffect(() => {
    if (
      !visible ||
      !foreground ||
      !waiting ||
      commitment?.opened ||
      !remaining ||
      opened.current === matchId
    )
      return;
    // Recheck at paint. A request, contact sheet or another modal can cover an auto-selected chat.
    const markVisible = () => {
      if (
        document.visibilityState !== 'visible' ||
        document.querySelector('dialog[open], [aria-modal="true"]')
      )
        return;
      if (opened.current === matchId) return;
      opened.current = matchId;
      void act(matchId, 'OPEN').catch(() => setError(true));
    };
    const frame = window.requestAnimationFrame(markVisible);
    const observer = new MutationObserver(markVisible);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'aria-modal'],
    });
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [foreground, visible, waiting, commitment?.opened, matchId, act, Boolean(remaining), attempt]);

  if (!current || !commitment) return null;
  if (!waiting)
    return (
      <p role="status" className="text-center py-2 text-xs bg-surface text-text-secondary">
        {commitment.outcome === 'AUTOMATIC'
          ? 'You continued together automatically.'
          : 'You both committed.'}
      </p>
    );
  async function commit() {
    if (!controls || !secondsRemaining(controls) || busy) return;
    if (commitment?.peerCommitted && !confirm) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    try {
      await act(matchId, 'COMMIT');
      setConfirm(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Commitment"
      className="shrink-0 border-b border-border bg-surface px-4 py-3 text-sm space-y-2"
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-40">
          <p className="font-semibold tabular-nums">
            {remaining ? 'Time to commit · ' + countdown(remaining) : 'Checking the outcome…'}
          </p>
          <p role="status" className="text-xs text-text-secondary">
            {commitment.peerCommitted
              ? peerName + ' committed to you.'
              : commitment.committed
                ? 'You committed. Waiting for ' + peerName + '.'
                : 'Both of you need to open this chat within 48 hours. If either person chose to unmatch at expiry, you must both commit to stay together.'}
          </p>
        </div>
        {remaining > 0 && !commitment.committed && !error && !failed && !confirm && (
          <button
            type="button"
            className="px-4 py-2 bg-accent rounded-xl text-bg font-semibold"
            disabled={busy || !commitment.opened}
            onClick={() => void commit()}
            data-track-exempt="disabled: private commitment"
          >
            {commitment.peerCommitted ? 'Commit back' : 'Commit'}
          </button>
        )}
      </div>
      {confirm && remaining > 0 && !commitment.committed && !failed && !error && (
        <>
          <p className="text-xs">
            Committing together clears both people’s other sent and received likes and ordinary hook
            requests. Archives and unarchive requests stay.
          </p>
          <div className="flex gap-4 justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirm(false)}
              data-track-exempt="disabled: cancel private commitment"
            >
              Cancel
            </button>
            <button
              type="button"
              className="font-semibold text-ig-blue"
              disabled={busy}
              onClick={() => void commit()}
              data-track-exempt="disabled: confirm private commitment"
            >
              Confirm commitment
            </button>
          </div>
        </>
      )}
      {(error || failed) && (
        <p role="alert">
          Couldn’t sync commitment.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => {
              opened.current = undefined;
              setError(false);
              setAttempt((v) => v + 1);
              void refresh();
            }}
            data-track-exempt="disabled: refresh private commitment"
          >
            Try again
          </button>
        </p>
      )}
    </section>
  );
}
