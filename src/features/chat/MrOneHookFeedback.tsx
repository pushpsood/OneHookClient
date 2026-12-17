import { Check, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useId, useState } from 'react';
import { submitChatFeedback } from '../../api/external-sdk-clients';

export function MrOneHookFeedback({ token }: { token: string }) {
  const [vote, setVote] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [editing, setEditing] = useState(false);
  const [sent, setSent] = useState(false);
  const [detail, setDetail] = useState('');
  const [error, setError] = useState(false);
  const notice = useId();

  async function rate(helpful: boolean, note?: string) {
    if (pending) return;
    setPending(true);
    setError(false);
    try {
      await submitChatFeedback(token, helpful, note);
      setVote(helpful);
      setSent(!!note);
      setEditing(false);
      setDetail('');
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="text-xs text-text mt-0.5" role="group" aria-label="Rate this reply">
      <div className="flex items-center gap-0.5">
        {[true, false].map(helpful => {
          const Icon = helpful ? ThumbsUp : ThumbsDown;
          return <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" key={String(helpful)} type="button" disabled={pending}
            aria-pressed={vote === helpful} aria-describedby={notice} aria-label={helpful ? 'Helpful' : 'Not helpful'}
            className="flex items-center justify-center rounded-full size-11 hover:bg-surface aria-pressed:bg-ig-blue/10 aria-pressed:text-ig-blue"
            onClick={() => void rate(helpful)}>
            <Icon size={17} fill={vote === helpful ? 'currentColor' : 'none'} />
          </button>;
        })}
        <span id={notice} className="flex-1 leading-tight opacity-75" hidden={vote !== undefined}>
          Rated excerpts stay for review even after chat deletion.
        </span>
        <span role="status" className="inline-flex items-center gap-1">
          {pending ? 'Saving…' : vote !== undefined && <><Check size={14}/>{sent ? 'Details sent' : 'Thanks'}</>}
        </span>
        {vote !== undefined && !editing && !sent &&
          <button data-track-exempt="disabled: private review controls are excluded from interaction analytics" type="button" disabled={pending} onClick={() => setEditing(true)}
            className="min-h-11 px-2 font-semibold underline underline-offset-2">Add details</button>}
      </div>
      {error && <p role="alert">Couldn’t save. Try again or reopen the chat.</p>}
      {editing && vote !== undefined && (
        <form onSubmit={e => { e.preventDefault(); if (detail.trim()) void rate(vote, detail.trim()); }}>
          <label className="block font-medium">
            {vote ? 'What went well?' : 'What went wrong?'} (optional)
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
