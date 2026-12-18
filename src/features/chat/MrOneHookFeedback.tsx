import { Check, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { RatingLocked, type ReplyRating } from '../../lib/mr-onehook-contract';
import { submitChatFeedback } from '../../api/external-sdk-clients';

export function MrOneHookFeedback({ token, rating }: { token: string; rating?: ReplyRating }) {
  // A recycled message row must not inherit another reply's vote or private draft.
  return <ReplyFeedback key={token} token={token} rating={rating} />;
}

function ReplyFeedback({ token, rating }: { key?: string; token: string; rating?: ReplyRating }) {
  const [saved, setSaved] = useState(rating);
  useEffect(() => {
    if (!rating) return;
    setSaved(current => !current || (!current.hasDetail && (rating.hasDetail || !rating.explainUntil ||
      (!current.extensionUsed && rating.extensionUsed))) ? rating : current);
  }, [rating]);
  const [locked, setLocked] = useState(false);
  const busy = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const lastEdit = useRef(0);
  const retryAfter = useRef(0);
  const [extending, setExtending] = useState(false);
  const vote = saved?.helpful;
  const sent = saved?.hasDetail;
  const deadline = saved?.explainUntil ? Date.parse(saved.explainUntil) : 0;
  const [now, setNow] = useState(Date.now);
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const canExplain = !locked && !sent && remaining > 0 && Date.now() < deadline;
  useEffect(() => {
    if (!saved) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      const time = Date.now();
      setNow(time);
      if (!deadline || time >= deadline || locked || sent) {
        // Hide the editor immediately. Keep the unsent draft in memory only while
        // waiting for confirmation of an extension that was requested in time.
        if (!extending || locked || sent) {
          setEditing(false);
          setDetail('');
          setError(false);
        }
        return;
      }
      timer = setTimeout(tick, Math.min(1000, deadline - time));
    };
    tick();
    if (!deadline || locked || sent || Date.now() >= deadline) return () => clearTimeout(timer);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [deadline, extending, locked, saved, sent]);
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [detail, setDetail] = useState('');
  const [error, setError] = useState(false);
  const notice = useId();

  useEffect(() => {
    const time = Date.now();
    if (!editing || pending || extending || saved?.extensionUsed || vote === undefined || locked || sent ||
        time < retryAfter.current || time >= deadline || deadline - time > 10000 ||
        !lastEdit.current || time - lastEdit.current > 10000 || document.visibilityState === 'hidden' ||
        !editor.current || editor.current !== document.activeElement || !detail.trim()) return;
    retryAfter.current = time + 3000;
    setExtending(true);
    void submitChatFeedback(token, vote, undefined, true).then(result => {
      // A delayed acknowledgement cannot undo a submitted explanation.
      if (result.extensionUsed && result.explainUntil) {
        setSaved(current => current?.explainUntil === saved?.explainUntil && !current?.hasDetail ? result : current);
      }
    }).catch(error => {
      if (error instanceof RatingLocked) {
        const confirmed = error.rating;
        if (confirmed) {
          setSaved(current => current?.hasDetail ? current : confirmed);
        } else setLocked(true);
      }
      retryAfter.current = Date.now() + 3000;
    }).finally(() => {
      setExtending(false);
      setNow(Date.now());
    });
  }, [deadline, detail, editing, extending, locked, now, pending, saved, sent, token, vote]);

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
        if (e.rating) setSaved(e.rating);
        else setLocked(true);
        setNow(Date.now());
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
        {(vote === undefined ? (locked ? [] : [true, false]) : [vote]).map(helpful => {
          const Icon = helpful ? ThumbsUp : ThumbsDown;
          return <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" key={String(helpful)} type="button" disabled={pending || vote !== undefined || locked}
            aria-pressed={vote === helpful} aria-describedby={notice} aria-label={helpful ? 'Helpful' : 'Not helpful'}
            className="flex items-center justify-center rounded-full size-11 hover:bg-surface aria-pressed:bg-ig-blue/10 aria-pressed:text-ig-blue"
            onClick={() => void rate(helpful)}>
            <Icon size={17} fill={vote === helpful ? 'currentColor' : 'none'} />
          </button>;
        })}
        <span id={notice} className="flex-1 leading-tight opacity-75" hidden={vote !== undefined || locked}>
          Your vote is final. Rated excerpts stay for review after chat deletion.
        </span>
        <span role="status" className="inline-flex items-center gap-1">
          {pending ? 'Saving…' : vote !== undefined && <><Check size={14}/>{sent ? 'Details sent' : vote ? 'Rated helpful' : 'Rated not helpful'}</>}
        </span>
        {canExplain && <span className="tabular-nums opacity-70">{saved?.extensionUsed && 'Extended · '}{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2,'0')} left</span>}
        {vote !== undefined && !editing && canExplain &&
          <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" type="button" disabled={pending} onClick={() => { if (Date.now() < deadline) setEditing(true); else setNow(Date.now()); }}
            className="min-h-11 px-2 font-semibold underline underline-offset-2">Add details</button>}
      </div>
      {locked && <p role="status">Feedback is locked. Reopen the chat to see your saved rating.</p>}
      {error && (!saved || canExplain) && <p role="alert">Couldn’t save. Try again or reopen the chat.</p>}
      {editing && canExplain && vote !== undefined && (
        <form onSubmit={e => { e.preventDefault(); if (detail.trim()) void rate(vote, detail.trim()); }}>
          <label className="block font-medium">
            {vote ? 'What went well?' : 'What went wrong?'} (optional, send once)
            <textarea ref={editor} autoFocus value={detail} maxLength={1000} rows={2} disabled={pending}
              onChange={e => {
                lastEdit.current = e.target.value.trim() ? Date.now() : 0;
                setDetail(e.target.value);
              }} placeholder="Please leave out private details"
              className="w-full mt-1 p-3 text-base rounded-xl border border-border bg-surface" />
          </label>
          <div className="flex justify-end gap-3">
            <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" type="button" disabled={pending} className="px-3 min-h-11" onClick={() => {
              lastEdit.current = 0; setEditing(false); setError(false); setDetail('');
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
