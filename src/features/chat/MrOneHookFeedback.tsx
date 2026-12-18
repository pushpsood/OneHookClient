import { Check, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { RatingLocked, type ReplyRating } from '../../lib/mr-onehook-contract';
import { submitChatFeedback } from '../../api/external-sdk-clients';

export function MrOneHookFeedback({ token, rating }: { token: string; rating?: ReplyRating }) {
  const [saved, setSaved] = useState(rating);
  const [locked, setLocked] = useState(false);
  const busy = useRef(false);
  const vote = saved?.helpful;
  const sent = saved?.hasDetail;
  const deadline = saved?.explainUntil ? Date.parse(saved.explainUntil) : 0;
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const canExplain = !locked && !sent && remaining > 0;
  useEffect(() => {
    if (!deadline) return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time >= deadline) {
        clearInterval(timer);
        setEditing(false);
        setDetail('');
      }
    };
    const timer = setInterval(tick, 1000);
    tick();
    return () => clearInterval(timer);
  }, [deadline]);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [detail, setDetail] = useState('');
  const [error, setError] = useState(false);
  const notice = useId();

  async function rate(helpful: boolean, note?: string) {
    if (busy.current || locked || (saved && (!note || saved.helpful !== helpful || sent || deadline <= Date.now()))) return;
    busy.current = true;
    setPending(true);
    setError(false);
    try {
      const acknowledgement = await submitChatFeedback(token, helpful, note);
      setNow(Date.now());
      setSaved(acknowledgement);
      setEditing(false);
      setDetail('');
    } catch (e) {
      if (e instanceof RatingLocked) {
        setLocked(true);
        setEditing(false);
        setDetail('');
      } else setError(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <div className="text-xs text-text mt-0.5" role="group" aria-label="Rate this reply">
      <div className="flex flex-wrap items-center gap-x-2">
        {(vote === undefined ? [true, false] : [vote]).map(helpful => {
          const Icon = helpful ? ThumbsUp : ThumbsDown;
          return <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" key={String(helpful)} type="button" disabled={pending || vote !== undefined || locked}
            aria-pressed={vote === helpful} aria-describedby={notice} aria-label={helpful ? 'Helpful' : 'Not helpful'}
            className="flex items-center justify-center rounded-full size-11 hover:bg-surface aria-pressed:bg-ig-blue/10 aria-pressed:text-ig-blue"
            onClick={() => void rate(helpful)}>
            <Icon size={17} fill={vote === helpful ? 'currentColor' : 'none'} />
          </button>;
        })}
        <span id={notice} className="flex-1 leading-tight opacity-75" hidden={vote !== undefined}>
          Your vote is final. Rated excerpts stay for review after chat deletion.
        </span>
        <span role="status" className="inline-flex items-center gap-1">
          {pending ? 'Saving…' : vote !== undefined && <><Check size={14}/>{sent ? 'Details sent' : vote ? 'Rated helpful' : 'Rated not helpful'}</>}
        </span>
        {canExplain && <span className="tabular-nums opacity-70">{remaining}s left</span>}
        {vote !== undefined && !editing && canExplain &&
          <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" type="button" disabled={pending} onClick={() => setEditing(true)}
            className="min-h-11 px-2 font-semibold underline underline-offset-2">Add details</button>}
      </div>
      {locked && <p role="status">Feedback is locked. Reopen the chat to see your saved rating.</p>}
      {error && <p role="alert">Couldn’t save. Try again or reopen the chat.</p>}
      {editing && canExplain && vote !== undefined && (
        <form onSubmit={e => { e.preventDefault(); if (detail.trim()) void rate(vote, detail.trim()); }}>
          <label className="block font-medium">
            {vote ? 'What went well?' : 'What went wrong?'} (optional, send once)
            <textarea autoFocus value={detail} maxLength={1000} rows={2} disabled={pending}
              onChange={e => setDetail(e.target.value)} placeholder="Please leave out private details"
              className="w-full mt-1 p-3 text-base rounded-xl border border-border bg-surface" />
          </label>
          <div className="flex justify-end gap-3">
            <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" type="button" disabled={pending} className="px-3 min-h-11" onClick={() => {
              setEditing(false); setError(false); setDetail('');
            }}>Skip</button>
            <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" type="submit" disabled={!detail.trim() || pending} className="font-semibold min-h-11 px-3 disabled:opacity-50">
              Send details
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
