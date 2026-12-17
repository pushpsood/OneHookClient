import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronRight, Search, Sparkles, X } from 'lucide-react';
import { searchDateCities } from '../../api/date-cities';
import { Screen, UiElement, trackProps } from '../../lib/analytics/analytics';
import type { MrOneHookMessage } from '../../lib/mr-onehook-contract';
import { MembershipCompareModal } from '../profile/MembershipCompareModal';
import { openMrOneHookPro } from '../../store/mr-onehook-pro-store';
import { GuideButton, replyGuide } from './MrOneHookGuide';

const preview = /^You mentioned [a-z, -]+\. Replace your current Discover preference with this one\? Nothing has changed yet\.\n\nReply “Confirm ([0-9A-F]{10})” or “Cancel \1” in this chat within five minutes\.$/;

export const BrowseInterests = createContext<((topics: string[]) => void) | undefined>(undefined);

export function previewCode(last?: MrOneHookMessage) {
  if (last?.role !== 'assistant' || last.isError) return;
  if (last.nextStep) return Date.parse(last.nextStep.expiresAt) > Date.now() ? last.nextStep.code : undefined;
  return preview.exec(last.content)?.[1];
}

export function DiscoverDecision({ code, send, topics }: { code: string; send: (text: string) => void; topics?: string[] }) {
  const browse = useContext(BrowseInterests);
  return <div role="group" aria-label="Review Discover preference" className="flex items-center gap-2 py-1 overflow-x-auto whitespace-nowrap">
    {browse && !!topics?.length && <GuideButton guide="browse" {...trackProps(UiElement.NAV_TAB_SELECT, { value: Screen.DISCOVER })}
      className="min-h-11 rounded-full px-4 text-sm font-medium cursor-pointer bg-ig-blue text-white"
      onClick={() => browse(topics)}>Show profiles</GuideButton>}
    {['Confirm', 'Cancel'].map((verb, index) =>
      <GuideButton guide={index ? 'cancel' : 'confirm'} key={verb + code} {...trackProps(UiElement.CHAT_SEND_BUTTON)}
        onClick={() => send(verb + ' ' + code)}
        className={'min-h-11 rounded-full px-4 text-sm font-medium cursor-pointer ' + (index || topics?.length ? 'text-text' : 'bg-ig-blue text-white')}>
        {index ? 'Cancel' : topics?.length ? 'Save for Discover' : 'Confirm Discover'}
      </GuideButton>)}
  </div>;
}

/** The destination is local and allowlisted. A click can open a page but never buys or sends. */
export function PlanLinks({ showPro }: { showPro: boolean }) {
  const [compare, setCompare] = useState(false);
  return <>
    <div className="flex flex-wrap items-center gap-2 mt-2" role="group" aria-label="OneHook plan options">
      <GuideButton guide="membership" {...trackProps(UiElement.PROFILE_UPGRADE_OPEN)}
        className="min-h-11 rounded-full px-4 font-medium cursor-pointer bg-ig-blue text-white"
        onClick={() => setCompare(true)}>Compare memberships</GuideButton>
      {showPro && <GuideButton guide="pro" {...trackProps(UiElement.CHAT_MR_ONEHOOK_GET_PRO, { value: 'composer' })}
        className="min-h-11 rounded-full px-4 font-medium cursor-pointer bg-surface-hover text-accent"
        onClick={openMrOneHookPro}>Mr OneHook Pro</GuideButton>}
    </div>
    {compare && <MembershipCompareModal open onClose={() => setCompare(false)} />}
  </>;
}

export function SuggestedReplies({ last, send, personal }: { last?: MrOneHookMessage; send: (text: string) => void; personal: boolean }) {
  const browse = useContext(BrowseInterests);
  const step = last?.role === 'assistant' && !last.isError && last.nextStep;
  if (!step || !(Date.parse(step.expiresAt) > Date.now())) return null;
  if (personal && browse && step.kind === 'browse' && step.topics?.length) {
    return <GuideButton guide="browse" {...trackProps(UiElement.NAV_TAB_SELECT, { value: Screen.DISCOVER })}
      onClick={() => browse(step.topics!)} className="min-h-11 rounded-full bg-surface-hover text-accent px-4">Show profiles</GuideButton>;
  }
  if (!step.replies?.length) return null;
  return <div className="flex gap-2 py-1 overflow-x-auto whitespace-nowrap" aria-label="Suggested replies">
    {step.replies.map(text => <GuideButton guide={replyGuide(step.kind, text)} key={text + step.expiresAt} {...trackProps(UiElement.CHAT_SEND_BUTTON)}
      className="min-h-11 rounded-full bg-surface-hover text-accent text-sm px-4 cursor-pointer"
      onClick={() => send(text)}>{text}</GuideButton>)}
  </div>;
}

type Mode = 'home' | 'city' | 'interest';


export function MrOneHookActions({ personal, send }: { personal: boolean; send: (text: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const [typed, setTyped] = useState('');
  const [details, setDetails] = useState('');
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [chosen, setChosen] = useState(false);
  const city = mode === 'city';
  const query = typed.trim();

  useEffect(() => {
    if (!mode) return;
    const node = dialog.current!;
    if (!node.open) node.showModal();
    node.querySelector('input')?.focus();
  }, [mode]);

  // Query only the dedicated city input. Draft messages and preferences stay on the device.
  useEffect(() => {
    if (!city || chosen || query.length < 2 || query.length > 100) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const places = await searchDateCities(query);
        if (active) {
          setSuggestions(places);
          setNotice(places.length ? '' : 'No suggestions. You can still use your typed city.');
        }
      } catch {
        if (active) setNotice('Search unavailable. You can still use your typed city.');
      }
    }, 280);
    return () => { active = false; clearTimeout(timer); };
  }, [city, chosen, query]);

  function close() {
    dialog.current?.close();
    setMode(null);
    setTyped('');
    setChosen(false);
    setDetails('');
    setSuggestions([]);
    setNotice('');
  }
  function submit(message: string) { close(); send(message); }
  const rows = personal ? [
    ['Review Discover', 'Review my matches', 'discover'],
    ['Weekly check-in', 'Weekly check-in', 'checkIn'],
    ['Reflect together', 'Help me reflect', 'reflect'],
    ['My saved preferences', 'Show my memory', 'memory'],
  ] as const : [
    ['Common ground', 'What do we have in common?', 'common'],
    ['Weekly check-in', 'Weekly check-in', 'checkIn'],
    ['Start a conversation', 'Give me an icebreaker', 'icebreaker'],
    ['Repair a misunderstanding', 'Help me apologize', 'repair'],
  ] as const;
  const row = 'flex w-full items-center gap-3 text-left px-3 py-2.5 min-h-11 rounded-xl hover:bg-surface-hover cursor-pointer';
  const field = 'block w-full rounded-xl border border-border bg-surface px-3 py-3 mt-1.5 text-base text-text focus:outline-accent';
  return <>
    <GuideButton guide="tools" aria-label="Mr OneHook tools" aria-haspopup="dialog" {...trackProps(UiElement.CHAT_MR_ONEHOOK_OPEN)}
      onClick={() => setMode('home')} className="grid size-11 place-items-center text-accent rounded-full hover:bg-surface-hover cursor-pointer">
      <Sparkles size={19} aria-hidden="true" />
    </GuideButton>
    {mode && <dialog ref={dialog} aria-label="Mr OneHook tools" onCancel={close}
      className="m-auto max-h-[86dvh] w-[min(26rem,92vw)] overflow-auto rounded-3xl p-4 text-text bg-surface-card backdrop:bg-black/30 shadow-xl">
      <div className="flex items-center justify-between pl-3">
        <h2 className="font-semibold">{mode === 'home' ? 'Mr OneHook' : city ? 'Plan a date' : 'Discover by interest'}</h2>
        <GuideButton guide="close" {...trackProps(UiElement.CHAT_MR_ONEHOOK_OPEN)} aria-label="Close tools" onClick={close} className="grid size-11 place-items-center cursor-pointer"><X size={18} /></GuideButton>
      </div>
      {mode === 'home' ? <div className="text-sm">
        <GuideButton guide="date" {...trackProps(UiElement.CHAT_MR_ONEHOOK_OPEN)} className={row} onClick={() => setMode('city')}><CalendarDays size={17} />Plan a date</GuideButton>
        {personal && <GuideButton guide="interests" {...trackProps(UiElement.CHAT_MR_ONEHOOK_OPEN)} className={row} onClick={() => setMode('interest')}><Search size={17} />Discover by interest</GuideButton>}
        {rows.map(([title, text, guide]) =>
          <GuideButton guide={guide} key={title} className={row} onClick={() => submit(text)} {...trackProps(UiElement.CHAT_SEND_BUTTON)}>
            <ChevronRight size={17} />{title}
          </GuideButton>)}
      </div> : <form className="space-y-3 p-2 text-sm" onSubmit={e => {
        e.preventDefault();
        if (query) submit(city ? 'Plan a date in ' + query + (details.trim() ? ' with ' + details.trim() : ' now') : 'Find me someone who enjoys ' + query);
      }}>
        <label className="block">{city ? 'City or town' : 'What would you like to share?'}
          <input className={field} autoComplete="off" value={typed} maxLength={city ? 150 : 180}
            placeholder={city ? 'Type a city, region or country' : 'Add one or more interests'}
            onChange={e => { setChosen(false); setTyped(e.target.value); setNotice(''); setSuggestions([]); }} />
        </label>
        {suggestions.length > 0 && <div>{suggestions.map(name =>
          <GuideButton guide="city" key={name} {...trackProps(UiElement.CHAT_MR_ONEHOOK_OPEN)} className={row} onClick={() => {
            setTyped(name); setChosen(true); setSuggestions([]);
          }}>{name}</GuideButton>)}</div>}
        {notice && <div role="status" className="text-text-muted">{notice}</div>}
        {!city && !query && <GuideButton guide="reuse" className="text-accent font-semibold py-2 cursor-pointer"
          {...trackProps(UiElement.CHAT_SEND_BUTTON)} onClick={() => submit('Preview my saved interests for Discover')}>
          Preview saved interests
        </GuideButton>}
        {city ? <label className="block">Time and preferences
          <input className={field} value={details} maxLength={200} onChange={e => setDetails(e.target.value)}
            placeholder="Now, or add a time, interests or budget" />
        </label> : <p>Review the suggestion before changing Discover.</p>}
        <GuideButton guide={city ? 'plan' : 'preview'} type="submit" disabled={!query} {...trackProps(UiElement.CHAT_SEND_BUTTON)}
          className="w-full min-h-11 rounded-full bg-ig-blue font-semibold text-white disabled:opacity-50 cursor-pointer">
          {city ? 'Plan here' : 'Preview preference'}
        </GuideButton>
      </form>}
    </dialog>}
  </>;
}

// Keep arbitrary messages as text. Only render links from the exact, allowlisted
// planner response format. The URL and attribution survive saved-chat reloads.
const credits = /\n\nGeoNames · (https:\/\/www\.geonames\.org\/\d+)(?:\nAdapted from MET Norway · updated ([^\n]{1,52})\n(https:\/\/api\.met\.no\/weatherapi\/locationforecast\/2\.0\/compact\?lat=-?\d{1,2}\.\d{4}&lon=-?\d{1,3}\.\d{4}))?\nCC BY 4\.0 · (https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/)$/;
const landmark = / (https:\/\/www\.geonames\.org\/\d+)(?=\n\n“)/;

export function MrOneHookReply({ text }: { text: string }) {
  const attribution = credits.exec(text);
  if (!attribution) return <span className="whitespace-pre-wrap">{text}</span>;
  const [, city, updated, forecast, license] = attribution;
  const body = text.slice(0, attribution.index);
  const place = landmark.exec(body);
  const source = (url: string, name: string) => (
    <a href={url}
      // TODO(telemetry-parity): switch to UiElement.CHAT_LINK_OPEN once enabled on web.
      data-track-exempt="disabled: pending telemetry web parity enablement for chat.link_open" className="underline underline-offset-2" referrerPolicy="no-referrer" rel="noopener noreferrer" target="_blank">{name}</a>
  );
  return <>
    <span className="whitespace-pre-wrap">{place ? body.replace(landmark, '') : body}</span>
    <div className="mt-3 border-t border-border/60 pt-2 text-xs text-text/75 leading-relaxed">
      {place && <>{source(place[1], 'View place')} · </>}{source(city, 'GeoNames')} · {source(license, 'CC BY 4.0')}
      {forecast && <div>Adapted from {source(forecast, 'MET Norway')} · updated {updated}</div>}
    </div>
  </>;
}
