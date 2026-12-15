import { useState } from 'react';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import type { MrOneHookMessage } from '../../lib/mr-onehook-contract';

const cities = ['Delhi', 'Mumbai', 'Bengaluru', 'Hyderabad', 'Chennai', 'Pune', 'Kolkata', 'Jaipur', 'London', 'New York', 'Singapore', 'Dubai'];
const interests = ['hiking', 'music', 'reading', 'travel', 'cooking', 'art', 'cinema', 'cycling', 'dancing', 'pets'];
const preview = /^You mentioned [a-z, -]+\. Replace your current Discover preference with this one\? Nothing has changed yet\.\n\nReply “Confirm ([0-9A-F]{10})” or “Cancel \1” in this chat within five minutes\.$/;

type Menu = 'home' | 'cities' | 'interests';
type Choice = [title: string, question: string];

export function MrOneHookActions({ personal, last, send }: {
  personal: boolean;
  last?: MrOneHookMessage;
  send: (text: string) => void;
}) {
  const [menu, setMenu] = useState<Menu>('home');
  // Only suggest commands for this assistant turn. The server owns expiry, scope and one-time use.
  const code = personal && last?.role === 'assistant' && !last.isError && preview.exec(last.content)?.[1];
  const choices: Choice[] = code ? [['Confirm Discover', 'Confirm ' + code], ['Cancel', 'Cancel ' + code]]
    : menu === 'cities' ? cities.map(city => [city, 'Plan a date in ' + city + ' now'])
    : menu === 'interests' && personal ? interests.map(topic => [topic, 'Find me someone who enjoys ' + topic])
    : [
        ['Check in', 'Weekly check-in'], ['Icebreaker', 'Give me an icebreaker'],
        ['Reflect', 'Help me reflect'], ['Apologize', 'Help me apologize'],
        ...(personal ? [['Matching status', 'Is my matching on?'], ['Memory', 'Show my memory'],
          ['OneHook help', 'How does OneHook matching work?']] as Choice[] : []),
      ];
  const style = 'shrink-0 snap-start rounded-full border border-border/70 bg-surface px-3.5 min-h-11 text-xs font-medium text-text hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent cursor-pointer';
  const button = (title: string, action: () => void, primary = false) => (
    <button key={title} type="button" onClick={action} {...trackProps(UiElement.CHAT_SEND_BUTTON)}
      className={style + (primary ? ' !bg-ig-blue !text-white' : '')}>{title}</button>
  );
  return (
    <div key={code || menu} role="group" aria-label={code ? 'Review Discover preference' :
      menu === 'cities' ? 'Choose a city for a date now' : menu === 'interests' ? 'Preview a Discover preference' : 'Ask Mr OneHook'}
      className="flex gap-2 overflow-x-auto snap-x py-1.5 px-0.5">
      {!code && (menu === 'home' ? <>
        {personal ? button('Discover by interest', () => setMenu('interests'))
          : button('Common ground', () => send('What do we have in common?'))}
        {button('Date now', () => setMenu('cities'))}
      </> : button('‹ Back', () => setMenu('home')))}
      {choices.map(([title, question], index) => button(title, () => {
        setMenu('home');
        send(question);
      }, !!code && index === 0))}
    </div>
  );
}
