import { useEffect, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ProfileApi } from '../../api/profile';
import { ModalDialog } from '../../components/common/ModalDialog';
import type { ChatNextStep, ChatRecommendation } from '../../lib/mr-onehook-contract';
import { viewPasses } from '../../lib/view-pass';
import type { MatchingProfile } from '../../types';
import { DiscoveryCard } from '../discovery/DiscoveryCard';
import { toCandidateData } from '../discovery/LikerProfileDialog';

type Note = (receipt: string, action: 'open' | 'dwell' | 'skip') => void;

export function SuggestedProfiles({ step, note }: { step: ChatNextStep; note: Note }) {
  const [selected, select] = useState<ChatRecommendation>();
  const [profile, setProfile] = useState<MatchingProfile | null>();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [expired, setExpired] = useState(false);
  const { profiles, viewPass, expiresAt } = step;
  useEffect(() => {
    const until = Date.parse(expiresAt) - Date.now();
    const timer = setTimeout(() => setExpired(true), Math.max(0, Math.min(until, 300_000)));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  useEffect(() => {
    if (!selected || !viewPass || expired) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    viewPasses.add(viewPass);
    if (viewPasses.passFor('profile.matching', selected.userId) !== viewPass) {
      setProfile(null);
      return;
    }
    void ProfileApi.getMatching(selected.userId).then(data => {
      if (!active) return;
      setProfile(data);
      note(selected.receipt, 'open');
      timer = setTimeout(() => {
        if (active && !document.hidden) note(selected.receipt, 'dwell');
      }, 10_000);
    }).catch(() => { if (active) setProfile(null); });
    return () => { active = false; clearTimeout(timer); };
  }, [selected, viewPass, expired, note]);

  if (!profiles?.length || !viewPass) return null;
  if (expired || !(Date.parse(expiresAt) > Date.now())) return <p>These profiles expired. Ask me for fresh suggestions.</p>;
  return <section aria-label="Suggested matches" className="mt-3 flex flex-col gap-2">
    {profiles.slice(0, 5).map(card => <article key={card.receipt}
      className="rounded-2xl bg-accent/5 border border-accent/15 px-3 pt-3">
      <button type="button" {...trackProps(UiElement.CHAT_PROFILE_OPEN)} className="flex gap-3 w-full items-start text-left cursor-pointer"
        aria-label={'View profile for ' + card.displayName} onClick={() => { setProfile(undefined); select(card); }}>
        <span aria-hidden className="grid place-items-center size-10 rounded-full bg-accent/10 text-accent font-semibold shrink-0">
          {Array.from(card.displayName)[0]}
        </span>
        <span className="flex-1 min-w-0">
          <strong className="block text-base">{card.displayName}</strong>
          <span className="block mt-1">{card.reason}</span>
          {card.difference && <span className="block text-xs leading-5 mt-1 text-text-secondary">{card.difference}</span>}
          <span className="inline-flex gap-1 min-h-11 items-center text-accent font-semibold">View profile <ChevronRight size={15} /></span>
        </span>
      </button>
      <button type="button" {...trackProps(UiElement.CHAT_PROFILE_OPEN, { action: 'dismiss' })} className="text-text-secondary border-t border-border/60 w-full min-h-11 font-medium cursor-pointer"
        disabled={skipped.includes(card.receipt)} onClick={() => {
          setSkipped(prev => [...prev, card.receipt]);
          note(card.receipt, 'skip');
        }}>{skipped.includes(card.receipt) ? 'Skipped' : 'Skip'}</button>
    </article>)}
    {selected && <ModalDialog open onClose={() => select(undefined)} label={selected.displayName} className="max-w-lg">
      <div className="flex items-center justify-between px-4 py-2 border-b border-border">
        <strong>{selected.displayName}</strong>
        <button type="button" {...trackProps(UiElement.CHAT_PROFILE_OPEN, { action: 'dismiss' })} aria-label="Close profile" className="grid place-items-center size-11 cursor-pointer"
          onClick={() => select(undefined)}><X size={20} /></button>
      </div>
      <div className="overflow-y-auto min-h-0 flex-1 p-4">
        {profile ? <DiscoveryCard candidate={toCandidateData({ fromUserId: selected.userId }, profile)} isPreview="read-only" /> :
          <p role="status">{profile === null ? 'This profile is no longer available.' : 'Opening profile…'}</p>}
      </div>
    </ModalDialog>}
  </section>;
}
