import { useEffect, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ProfileApi } from '../../api/profile';
import { ModalDialog } from '../../components/common/ModalDialog';
import type { ChatNextStep, ChatRecommendation } from '../../lib/mr-onehook-contract';
import { decodeViewPass, viewPasses } from '../../lib/view-pass';
import type { MatchingProfile } from '../../types';
import { DiscoveryCard } from '../discovery/DiscoveryCard';
import { toCandidateData } from '../discovery/LikerProfileDialog';

type Note = (receipt: string, action: 'open' | 'dwell' | 'skip') => void;

function MatchPhoto({ card, pass }: { card: ChatRecommendation; pass: string }) {
  const { photoKey, userId, displayName } = card;
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    setSrc(undefined);
    if (typeof photoKey !== 'string' || photoKey.includes('..') ||
        !(photoKey.startsWith(`media/${userId}/chat/`) || photoKey.startsWith(`media/${userId}/matching/`))) return;
    const grant = decodeViewPass(pass);
    if (grant?.aud !== 'profile.matching' || !grant.tgt.includes(userId) || grant.exp * 1000 <= Date.now()) return;
    let active = true;
    void ProfileApi.getDownloadUrl(photoKey, 'THUMBNAIL', pass).then(({ downloadUrl }) => {
      if (active && downloadUrl.startsWith('https://') && grant.exp * 1000 > Date.now()) setSrc(downloadUrl);
    }).catch(() => { /* Keep the initial when a picture is unavailable. */ });
    return () => { active = false; };
  }, [photoKey, userId, pass]);

  return <span aria-hidden className="grid place-items-center w-16 h-[84px] rounded-xl overflow-hidden bg-accent/10 text-accent font-semibold shrink-0">
    {src ? <img src={src} alt="" width={64} height={84} className="w-full h-full object-cover"
      referrerPolicy="no-referrer" onError={() => setSrc(undefined)} /> : Array.from(displayName)[0]}
  </span>;
}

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
      className="relative rounded-2xl bg-accent/5 border border-accent/15 px-3 pt-3">
      <button type="button" {...trackProps(UiElement.CHAT_PROFILE_OPEN)} className="block w-full text-left cursor-pointer"
        aria-label={'View profile for ' + card.displayName} onClick={() => { setProfile(undefined); select(card); }}>
        <span className="flex gap-3 items-start pb-3">
          <MatchPhoto card={card} pass={viewPass} />
          <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">
            <strong className="block text-base">{card.displayName}</strong>
            <span className="block mt-1">{card.reason}</span>
            {card.difference && <span className="block text-xs leading-5 mt-1 text-text-secondary">{card.difference}</span>}
          </span>
        </span>
        <span className="flex gap-1 min-h-11 items-center border-t border-accent/10 pr-16 text-accent font-semibold">
          View profile <ChevronRight size={15} className="shrink-0" />
        </span>
      </button>
      <button type="button" {...trackProps(UiElement.CHAT_PROFILE_OPEN, { action: 'dismiss' })}
        className="absolute bottom-0 right-3 w-16 min-h-11 text-right text-text-secondary font-medium cursor-pointer disabled:cursor-default"
        title="Helps tailor future suggestions. No swipe is sent."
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
