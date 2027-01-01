import { useEffect, useState } from 'react';
import type { PrivateSubmission, UserProfile } from '../../types';
import { ProfileApi } from '../../api/profile';
import { toUserProfile } from '../../lib/profile-model';
import { useAppStore } from '../../store/app-store';
import { UiElement, trackProps } from '../../lib/analytics/analytics';

function label(field: string) {
  if (field.startsWith('prompt:')) return 'Prompt answer';
  if (field.startsWith('image:')) return 'Prompt photo';
  return ({ avatar: 'Profile photo', displayName: 'Display name', voice: 'Voice note',
    currentLocation: 'Current location' } as Record<string, string>)[field]
    ?? (field[0].toUpperCase() + field.slice(1)).replace(':', ' ');
}

function PrivatePreview({ item }: { item: PrivateSubmission }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!item.mediaKey) return;
    const abort = new AbortController();
    let preview: string | undefined;
    void ProfileApi.downloadMedia(item.mediaKey, undefined, abort.signal).then(blob => {
      if (!abort.signal.aborted) {
        preview = URL.createObjectURL(blob);
        setUrl(preview);
      }
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => { abort.abort(); if (preview) URL.revokeObjectURL(preview); };
  }, [item.mediaKey]);
  if (!url) return <p role="status">{failed ? 'Preview unavailable' : 'Loading private preview…'}</p>;
  if (item.field === 'voice') return <audio controls src={url} className="w-full" />;
  if (item.field.startsWith('video:')) return <video controls src={url} className="max-h-64 w-full" />;
  return <img src={url} alt="Private submission" className="max-h-64 object-contain" />;
}

export function PrivateCorrections({ user, disabled }: { user: UserProfile; disabled: boolean }) {
  const [selected, select] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const items = (user.privateSubmissions ?? []).filter(i => i.expiresAt * 1000 > now);
  const expiry = Math.min(...items.map(i => i.expiresAt * 1000));
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(86400000, Math.max(1, expiry - Date.now())));
    return () => clearTimeout(timer);
  }, [expiry, now]);
  if (!items.length) return null;

  async function save(item: PrivateSubmission, discard: boolean) {
    const store = useAppStore.getState;
    const active = store().currentUser;
    const token = item.scope === 'CHAT' ? user.chatEditToken : user.editToken;
    if (!token || active?.id !== user.id || busy || disabled || item.expiresAt * 1000 <= Date.now()) return;
    setBusy(true);
    setError('');
    try {
      const value = text.trim();
      if (discard) await ProfileApi.discardCorrection(item.scope, token, item.id);
      else if (item.field === 'displayName') await ProfileApi.upsertChat({ displayName: value, editToken: token });
      else if (item.field.startsWith('prompt:')) {
        const promptId = item.field.slice(7);
        const prompts = user.prompts ?? [];
        const imageKey = prompts.find(p => p.promptId === promptId)?.imageKey;
        await ProfileApi.upsertMatching({editToken: token, prompts: [...prompts.filter(p => p.promptId !== promptId),
          {promptId, answer: value, imageKey}] });
      } else if (['bio','work','education','hometown','currentLocation'].includes(item.field)) {
        await ProfileApi.upsertMatching({editToken: token, [item.field]: value});
      } else throw new Error('Review your latest profile.');
      const refreshed = toUserProfile(await ProfileApi.getMine());
      if (store().currentUser === active && refreshed.id === user.id) store().setCurrentUser(refreshed);
      select('');
      setText('');
    } catch {
      setError('Refresh your profile and review the latest version before trying again.');
    } finally { setBusy(false); }
  }

  return <section aria-label="Private submissions" className="mb-4 space-y-3 rounded-xl border border-border bg-surface p-4">
    <h2 className="font-semibold">Changes that need review</h2>
    <p className="text-sm text-text-secondary">Only you can see these submissions. Any earlier approved version stays visible until you remove it.</p>
    {items.map(item => <div key={item.id} className="space-y-2">
      <button type="button" className="text-sm font-semibold underline" aria-expanded={selected === item.id}
        {...trackProps(UiElement.PROFILE_EDIT_OPEN)} disabled={busy} onClick={() => {
          select(selected === item.id ? '' : item.id); setText(item.text ?? ''); setError('');
        }}>Review {label(item.field)} · Available until {new Date(item.expiresAt * 1000).toLocaleDateString()}</button>
      {selected === item.id && <>
        <p className="text-sm">{item.reason === 'AI_GENERATED_IMAGE' ? 'Choose a photo that isn’t AI generated.' : 'This submission didn’t meet our guidelines.'}</p>
        {item.mediaKey ? <><PrivatePreview item={item} /><p className="text-sm">Upload a replacement in your profile editor.</p></> :
          <textarea aria-label={'Correct ' + label(item.field)} className="w-full rounded-lg border border-border bg-bg p-2"
            value={text} onChange={e => setText(e.target.value)} />}
        {disabled && <p className="text-sm">Finish your current profile edits first.</p>}
        <div className="flex gap-3">
          {!item.mediaKey && <button type="button" className="font-semibold text-accent disabled:opacity-50" {...trackProps(UiElement.PROFILE_EDIT_SAVE)}
            disabled={busy || disabled || !text.trim() || text.trim() === item.text} onClick={() => void save(item, false)}>Submit correction</button>}
          <button type="button" className="text-sm underline" {...trackProps(UiElement.PROFILE_EDIT_CHOICE_SELECT)}
            disabled={busy || disabled} onClick={() => void save(item, true)}>Discard submission</button>
        </div>
        {error && <p role="alert">{error}</p>}
      </>}
    </div>)}
  </section>;
}
