import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import { DISCOVERY_PLAN_COPY, WEB_DISCOVERY_REQUIREMENT } from '../../config/membership.config';

type Guide = readonly [summary: string, detail: string];

const guides = {
  webDiscovery: [
    WEB_DISCOVERY_REQUIREMENT,
    'Standalone Mr OneHook Pro covers chat. Compare memberships to see what Infinity includes. Opening the comparison won’t change your plan.',
  ],
  membership: [
    'See which OneHook membership covers saving interests in Discover.',
    DISCOVERY_PLAN_COPY + ' Opening this page won’t change your membership.',
  ],
  pro: [
    'See your chat plan and available subscription options.',
    'Pro is available separately and included with Infinity. Chat Pro alone doesn’t unlock saving interests in Discover. Opening the page won’t buy anything.',
  ],
  browse: [
    'See potential matches for these interests just this once. Your saved interests stay the same.',
    'Discover is where you browse people you might want to meet. Opening profiles won’t send a like or message.',
  ],
  confirm: [
    'Use these interests for future suggestions in Discover, where you browse potential matches.',
    'This replaces your previous Discover interests. Mr OneHook will confirm whether the update worked. Nobody gets a like or message.',
  ],
  cancel: [
    'Discard this suggestion and keep your current Discover interests.',
    'You can ask Mr OneHook to try different interests whenever you like.',
  ],
  done: [
    'Tell Mr OneHook you’re finished with this search.',
    'Your chat and saved interests stay as they are. You can start another search later.',
  ],
  interests: [
    'Enter interests you’d like to share with someone.',
    'With matching on, you can browse profiles once without a save. Confirming a save changes your future Discover suggestions.',
  ],
  common: [
    'Ask Mr OneHook what you and this person have in common.',
    'Use shared interests as a starting point for a conversation. Nothing is sent to the other person.',
  ],
  date: [
    'Choose or type a city and add any details for your date plan.',
    'You can include the time, a budget or activities. Nothing goes to Mr OneHook until you choose Plan here.',
  ],
  checkIn: [
    'Ask Mr OneHook to guide you through a weekly check-in.',
    'Talk through what went well, what felt difficult and one thing you’d like to try next.',
  ],
  icebreaker: [
    'Ask for an opening message you could use to start a conversation.',
    'Review it, change the tone or try another idea. You decide whether to send it to anyone.',
  ],
  reflect: [
    'Ask for help sorting through something on your mind.',
    'Describe what happened and explore how you feel, what you need and what to do next.',
  ],
  repair: [
    'Ask for help putting an apology into words.',
    'Describe what happened and what you’d like to take responsibility for. You choose whether to share the draft.',
  ],
  discover: [
    'Ask how your matching settings affect whom you see in Discover.',
    'Discover is where you browse people you might want to meet. Reviewing your settings won’t change them.',
  ],
  reuse: [
    'Ask to preview interests you’ve already shared with Mr OneHook.',
    'Review the suggestion before deciding whether to use it for future profiles in Discover.',
  ],
  memory: [
    'Ask what Mr OneHook remembers about your preferences.',
    'See what Mr OneHook can use to personalize answers. Viewing this won’t change your saved interests.',
  ],
  tools: [
    'Open Mr OneHook’s shortcuts for this chat.',
    'Touch and hold a shortcut to see what it does before you choose it.',
  ],
  city: [
    'Fill in this city for your date plan.',
    'You can change the city and add a time or budget before asking Mr OneHook.',
  ],
  suggestion: [
    'Send this reply to Mr OneHook to continue the conversation.',
    'You can also type your own reply. Nothing is sent to another person.',
  ],
  both: [
    'Keep the earlier interests and add the new ones to your preview.',
    'You can review the combined list before saving anything.',
  ],
  only: [
    'Use only the new interests in your preview.',
    'This removes the earlier interests from the preview. Your saved interests stay the same.',
  ],
  plan: [
    'Send the city and any details to Mr OneHook for date ideas.',
    'You can ask for a different plan afterward. This doesn’t book anything or invite anyone.',
  ],
  preview: [
    'Send your interests to Mr OneHook for a preview.',
    'Review the suggestion first. Showing profiles leaves your saved interests unchanged. Saving replaces them.',
  ],
  close: [
    'Close the shortcut menu without sending a request.',
    'Any city, interests or other details typed in this menu will be cleared.',
  ],
} as const satisfies Record<string, Guide>;

const replies = new Map([
  ['Help me start', 'Get a first question to begin your check-in.'],
  ['Ask one question at a time', 'Work through your check-in one answer at a time.'],
  ['Help me find the words', 'Get a draft apology based on what you’ve shared.'],
  ['I need space', 'Explore how to ask for a break before continuing the conversation.'],
  ['Help me name the feeling', 'Find words for the feelings you described.'],
  ['Set a boundary', 'Work out how to explain a limit respectfully.'],
  ['Just listen', 'Ask for a listening ear without suggestions or advice.'],
  ['One small step', 'Choose one manageable thing to try next.'],
  ['Try another exercise', 'Try a different grounding exercise at your own pace.'],
  ['Help me move on', 'Talk through a rejection and how to take care of yourself.'],
  ['Help me give them space', 'Think through how to respect the other person’s request for distance.'],
  ['Give me an icebreaker', 'Get an opening line based on what you have in common.'],
  ['Plan a date', 'Turn what you have in common into a date idea.'],
  ['Make it playful', 'Get a more playful version of the last draft.'],
  ['More direct', 'Get a clearer, more direct version of the last draft.'],
  ['Shorter', 'Trim the last draft to a shorter message.'],
  ['Something cheaper', 'Look for a lower-cost version of the date plan.'],
  ['Indoors', 'Adapt the date plan for an indoor setting.'],
  ['Draft an invite', 'Get an invitation based on the date plan for you to review.'],
  ['At home', 'Explore ways to celebrate at home.'],
  ['On a budget', 'Explore low-cost ways to celebrate.'],
  ['What is a hook?', 'Learn what a hook means and how it works in OneHook.'],
  ['Is matching optional?', 'Learn what you can do in OneHook with matching turned off.'],
  ['Find a match', 'Start a search by telling Mr OneHook what you’d like to have in common.'],
  ['Show my memory', 'Review what Mr OneHook remembers about your preferences.'],
  ['Preview my saved interests for Discover', 'Review saved interests before deciding whether to use them for future suggestions.'],
  ['Review my matches', 'Review the settings that affect the profiles you see in Discover.'],
]);

export function replyGuide(kind: string, text: string): Guide {
  if (kind === 'refine' && text === 'Both') return guides.both;
  if (kind === 'refine' && text.startsWith('Just ')) return guides.only;
  const explanation = replies.get(text);
  return explanation ? [explanation, 'Tapping sends this request to Mr OneHook. Nothing is sent to another person.'] : guides.suggestion;
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { guide: keyof typeof guides | Guide };

/** A guide is local to its trigger. It has no send, browse or save callback. */
export function GuideButton({ guide, type = 'button', ...trackAttrs }: Props) {
  const [summary, detail] = typeof guide === 'string' ? guides[guide] : guide;
  const [title, setTitle] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null);
  const consumed = useRef(false);
  const dismissPressed = useRef(false);
  const id = useId();

  const cancel = useCallback(function clearHold() {
    if (!hold.current) return;
    window.clearTimeout(hold.current.timer);
    hold.current = null;
    window.removeEventListener('blur', clearHold);
    window.removeEventListener('scroll', clearHold, true);
  }, []);

  function explain() {
    cancel();
    const button = trigger.current;
    if (!button || button.disabled) return;
    consumed.current = true;
    dismissPressed.current = false;
    setTitle(button.getAttribute('aria-label') || button.textContent || 'Mr OneHook');
  }

  useEffect(() => cancel, [cancel, summary, detail]);

  useEffect(() => {
    if (!title) return;
    const card = dialog.current!;
    card.showModal();
    return () => card.close();
  }, [title]);

  function dismiss() {
    dialog.current?.close();
    setTitle('');
    trigger.current?.focus({ preventScroll: true });
  }

  return <>
    <button ref={trigger} type={type} {...trackAttrs}
      aria-description={summary} aria-disabled={title ? true : undefined} aria-keyshortcuts={trackAttrs.disabled ? undefined : 'F1'}
      title={trackAttrs.disabled ? summary : summary + ' Hold or press F1 for details.'}
      style={{ WebkitTouchCallout: 'none', userSelect: 'none', ...trackAttrs.style }}
      onPointerDown={event => {
        cancel();
        if (event.button !== 0 || event.isPrimary === false) return;
        consumed.current = false;
        hold.current = { timer: window.setTimeout(explain, 450), x: event.clientX, y: event.clientY };
        window.addEventListener('blur', cancel);
        window.addEventListener('scroll', cancel, true);
      }}
      onPointerMove={event => {
        const start = hold.current;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) cancel();
      }}
      onPointerLeave={cancel} onPointerUp={cancel} onPointerCancel={cancel}
      onContextMenu={event => { event.preventDefault(); explain(); }}
      onKeyDown={event => {
        if (event.key === 'F1' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          explain();
        } else if (event.key === 'Enter' || event.key === ' ') consumed.current = false;
      }}
      onClickCapture={event => {
        // Also cancel the browser's synthetic click and default form submit on release.
        if (title || (consumed.current && event.detail !== 0)) {
          event.stopPropagation();
          event.preventDefault();
        }
      }}
    />
    {title && createPortal(
      <dialog ref={dialog} aria-labelledby={id} aria-describedby={id + '-body'}
        onCancel={event => { event.stopPropagation(); event.preventDefault(); dismiss(); }}
        className="m-auto w-[min(23rem,92vw)] rounded-3xl bg-surface-card p-5 text-text shadow-xl backdrop:bg-black/35">
        <h2 id={id} className="flex items-center gap-2 text-base font-semibold break-words">
          <CircleHelp size={20} aria-hidden="true" className="shrink-0 text-accent" />{title}
        </h2>
        <div id={id + '-body'} className="mt-3 space-y-2 text-sm leading-relaxed">
          <p>{summary}</p>
          <p className="text-text/80">{detail}</p>
        </div>
        <button type="button" data-track-exempt="backdrop: closes local shortcut help without activating the shortcut"
          onPointerDown={() => { dismissPressed.current = true; }}
          onClick={event => {
            // On touch screens the original release can land on this newly opened button.
            if (event.detail === 0 || dismissPressed.current) dismiss();
          }} className="mt-4 w-full min-h-11 cursor-pointer rounded-full bg-ig-blue text-sm font-semibold text-white">
          Got it
        </button>
      </dialog>, document.body)}
  </>;
}
