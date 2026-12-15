import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowLeftRight, Check, Clock3, MapPin } from 'lucide-react';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { hideMrOneHook } from '../Chatbot/ChatbotWidget';

type Priority = 'language' | 'interest';
type Example = {
  name: string;
  distance: number;
  radius: number;
  ready: boolean;
  goal?: string;
  language: boolean;
  interest: boolean;
  reason: string;
  color: string;
};

// Fictional people. Two known soft preferences on each side, with one reverse match each.
// The person with the smaller radius is intentionally closer to show why both limits matter.
const examples: Example[] = [
  {
    name: 'Leela',
    goal: 'Marriage',
    distance: 12,
    radius: 20,
    ready: true,
    language: false,
    interest: true,
    reason: 'You both like live music.',
    color: '#F6E0DF',
  },
  {
    name: 'Sam',
    goal: 'Partnership',
    distance: 8,
    radius: 18,
    ready: true,
    language: true,
    interest: false,
    reason: 'You both speak Hindi.',
    color: '#DCE7F7',
  },
  {
    name: 'Ari',
    goal: 'Marriage',
    distance: 6,
    radius: 4,
    ready: true,
    language: true,
    interest: true,
    reason: 'They prefer to meet within 4 km.',
    color: '#E2EEE4',
  },
  {
    name: 'Dara',
    distance: 3,
    radius: 20,
    ready: false,
    language: true,
    interest: true,
    reason: 'Their introduction window has ended.',
    color: '#ECE1F3',
  },
];

export function exampleIntroductions(priority: Priority, radius: number, requireMarriage = false) {
  return examples
    .map((person) => {
      const goalFits = !requireMarriage || person.goal === 'Marriage';
      const fits = person.distance <= Math.min(radius, person.radius) && person.ready && goalFits;
      const myFit =
        (1 + Number(person.language) + Number(person.interest) + Number(person[priority])) / 5;
      const theirFit = (1 + 1) / (2 + 2);
      const score = (2 * myFit * theirFit) / (myFit + theirFit);
      return {
        ...person,
        fits,
        score,
        explanation: person.distance > radius ? 'Outside the distance you chose.'
          : person.ready && !goalFits ? 'A different goal. A shared language can’t override your requirement.'
          : person.reason,
      };
    })
    .sort((a, b) => Number(b.fits) - Number(a.fits) || (a.fits ? b.score - a.score : 0));
}

export function ScienceBestFit() {
  const [priority, setPriority] = useState<Priority>('interest');
  const [requireMarriage, setRequireMarriage] = useState(false);
  const [radius, setRadius] = useState(20);
  const reduce = useReducedMotion();
  const choices = exampleIntroductions(priority, radius, requireMarriage);
  const eligible = choices.filter((c) => c.fits);
  return (
    <section
      id="best-fit"
      {...hideMrOneHook}
      aria-labelledby="fit-heading"
      className="scroll-mt-16 bg-white text-[#101522] px-5 sm:px-10 py-16 sm:py-24"
    >
      <div className="max-w-6xl mx-auto grid lg:grid-cols-[0.88fr_1.12fr] gap-10 lg:gap-20 items-center">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-[#546682]">
            Best fit in Likes
          </p>
          <h2
            id="fit-heading"
            className="mt-5 text-[2.85rem] sm:text-6xl font-light leading-[1.04] tracking-[-0.045em]"
          >
            One conversation.
            <br />
            <em className="font-serif text-[#1F3A6B]">Two sets of choices.</em>
          </h2>
          <p className="mt-6 max-w-lg text-base sm:text-lg leading-relaxed text-[#485365]">
            A like tells you someone is interested. Best fit asks two more questions. Do you both
            have time to talk? Do you each meet the other’s requirements?
          </p>
          <ol className="mt-8 space-y-6">
            {(
              [
                [
                  Clock3,
                  'Choose your moment',
                  'Opt in for 72 hours when you have one free conversation slot. You can stop at any time. Only likes sent during the sender’s current window qualify.',
                ],
                [
                  ArrowLeftRight,
                  'Check both ways',
                  'Leave your goal open, prefer it, or require the same goal. A requirement from either of you rules out different or missing answers. Boosts and roses carry no extra weight in Best fit.',
                ],
                [
                  Check,
                  'Make the second choice',
                  'Review the reason and profile, pass, or like back. A conversation opens only after we confirm both people still have space.',
                ],
              ] as const
            ).map(([Symbol, title, detail]) => {
              return (
                <li key={title} className="flex gap-4 items-start">
                  <span className="rounded-full bg-[#EFF3F9] p-2.5 text-[#1F3A6B] shrink-0">
                    <Symbol size={18} aria-hidden="true" />
                  </span>
                  <div>
                    <h3 className="font-semibold">{title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-[#505B6C]">{detail}</p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="rounded-[2rem] border border-[#DCE2EB] bg-[#F4F6F9] p-5 sm:p-8 shadow-[0_18px_60px_-36px_rgba(31,58,107,0.35)]">
          <p className="text-[11px] font-semibold uppercase tracking-[0.19em] text-[#57667C]">
            Try a fictional example
          </p>
          <div className="mt-5 flex items-center justify-between gap-4">
            <label htmlFor="example-distance" className="font-medium">
              Your distance limit
            </label>
            <span className="flex items-center gap-1.5 tabular-nums text-[#1F3A6B]">
              <MapPin aria-hidden size={16} />
              {radius} km
            </span>
          </div>
          <input
            id="example-distance"
            className="mt-3 w-full accent-[#1F3A6B] cursor-pointer"
            type="range"
            min={4}
            max={25}
            step={1}
            aria-valuetext={radius + ' kilometres'}
            value={radius}
            onChange={(e) => setRadius(Number(e.target.value))}
            data-track-exempt="continuous: demonstration slider changes continuously"
          />
          <label className="mt-4 flex gap-3 rounded-2xl bg-white p-4 border border-[#D5DDEB] cursor-pointer">
            <input className="mt-1 size-4 shrink-0 accent-[#1F3A6B]" type="checkbox"
              checked={requireMarriage}
              {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
              onChange={(e) => setRequireMarriage(e.target.checked)} />
            <span><span className="font-semibold">Require marriage as a shared goal</span>
              <span className="block text-sm mt-1 leading-5 text-[#4C5871]">
                In this example Leela chose marriage. Sam chose partnership. See what changes when this is essential.
              </span>
            </span>
          </label>
          <p className="mt-5 font-medium" id="example-priority">
            Which matters more?
          </p>
          <div
            role="group"
            aria-labelledby="example-priority"
            className="mt-2 flex gap-1 rounded-full p-1 bg-[#E1E6EE]"
          >
            {(['interest', 'language'] as const).map((p) => (
              <button
                key={p}
                type="button"
                {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                aria-pressed={priority === p}
                onClick={() => setPriority(p)}
                className="flex-1 cursor-pointer rounded-full px-2 py-2.5 text-sm font-medium text-[#4C5871] aria-pressed:bg-[#1F3A6B] aria-pressed:text-white"
              >
                {p === 'interest' ? 'Shared interests' : 'Language'}
              </button>
            ))}
          </div>
          <div aria-live="polite" aria-atomic="true" className="mt-7">
            <p className="font-semibold text-sm text-[#1F3A6B]">
              {eligible.length
                ? eligible.length === 1
                  ? 'One person qualifies'
                  : eligible.length + ' people qualify'
                : requireMarriage ? 'No one meets both limits' : 'No one qualifies at this distance'}
            </p>
            <ol className="space-y-2 mt-3">
              {choices.map((person, index) => (
                <motion.li
                  key={person.name}
                  layout={!reduce}
                  transition={{ duration: reduce ? 0 : 0.3 }}
                  className={
                    'flex items-center gap-3 p-3 min-h-[74px] rounded-2xl border ' +
                    (person.fits ? 'bg-white border-[#D5DDEB]' : 'border-transparent bg-[#EBEFF4]')
                  }
                >
                  <span
                    aria-hidden
                    className="grid place-items-center rounded-full shrink-0 size-10 font-serif text-xl text-[#223552]"
                    style={{ background: person.color }}
                  >
                    {person.name[0]}
                  </span>
                  <div className="flex-1">
                    <div className="flex gap-x-2 flex-wrap items-baseline">
                      <strong className="text-sm">{person.name}</strong>
                      <span className="text-xs text-[#536075]">{person.distance} km away</span>
                    </div>
                    <p className="text-xs text-[#536075] mt-0.5 leading-relaxed">
                      {person.explanation}
                    </p>
                  </div>
                  <span
                    className={
                      'text-xs shrink-0 font-medium ' +
                      (person.fits ? 'text-[#1F3A6B]' : 'text-[#59657A]')
                    }
                  >
                    {person.fits ? '#' + (index + 1) : 'Hidden'}
                  </span>
                </motion.li>
              ))}
            </ol>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-[#536075]">
            You meet one of Leela’s two preferences and one of Sam’s. Try switching priorities or
            shortening your radius. In the app, hidden profiles and private limits stay hidden.
          </p>
        </div>
      </div>
    </section>
  );
}

export function ScienceEvidence() {
  return (
    <section
      {...hideMrOneHook}
      className="bg-[#13233E] text-white px-6 py-20 sm:py-28"
      aria-labelledby="research-title"
    >
      <div className="max-w-5xl mx-auto">
        <p className="uppercase tracking-[0.21em] text-xs font-semibold text-[#C4D2EA]">
          Research and limits
        </p>
        <h2 id="research-title" className="mt-5 text-4xl sm:text-6xl font-light tracking-tight">
          Can a formula predict <em className="font-serif text-[#D1DBEF]">chemistry?</em>
        </h2>
        <p className="max-w-3xl text-lg text-[#DBE1EC] leading-relaxed mt-6">
          A list can help you choose whom to meet. Only a conversation can tell you how it feels.
          These studies inform our design. They did not test OneHook.
        </p>
        <div className="grid md:grid-cols-3 gap-9 mt-11">
          {[
            [
              'Readiness',
              'People who felt ready for commitment were more likely to pursue a relationship. We ask you directly when you have time. Our 72-hour window is a product choice.',
              'Hadden, Agnew & Tan',
              'https://pubmed.ncbi.nlm.nih.gov/29637847/',
            ],
            [
              'Preferences',
              'A study across 43 countries found a modest link between a person’s stated ideals and their evaluations of partners. We respect firm limits and give flexible preferences a smaller role.',
              'Eastwick and colleagues',
              'https://pubmed.ncbi.nlm.nih.gov/39480282/',
            ],
            [
              'Attraction',
              'In two speed-dating studies, answers given before meeting could not reliably predict the unique attraction between two particular people. That’s why we don’t show a chemistry percentage.',
              'Joel, Eastwick & Finkel',
              'https://journals.sagepub.com/doi/abs/10.1177/0956797617714580',
            ],
          ].map(([title, copy, label, url]) => (
            <article key={title} className="border-t border-white/25 pt-5 flex flex-col">
              <h3 className="text-xl font-semibold">{title}</h3>
              <p className="mt-3 text-[#D3DBEA] text-sm leading-6 flex-1">{copy}</p>
              <a
                className="text-sm mt-5 underline underline-offset-4"
                {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                href={url}
                target="_blank"
                rel="noreferrer"
              >
                {label} ↗
              </a>
            </article>
          ))}
        </div>
        <p className="mt-12 text-[#D3DBEA] max-w-3xl text-sm leading-6">
          We rank everyone who qualifies before showing you the first three. You can ask for more.
          Best fit compares each person’s known preferences with the other’s answers. By default,
          important preferences count twice. A harmonic mean combines the two results, so a strong
          fit in one direction cannot hide a weak one in the other. These settings are our starting
          point. We have no evidence yet that this ordering leads to lasting relationships.
        </p>
        <p className="mt-4 text-[#D3DBEA] max-w-3xl text-sm leading-6">
          During your 72 hours, Discover considers a wider set of profiles before building your page.
          Among those who qualify, people who opted in come first. They may still be
          deciding whether to like you. Only Best fit in Likes starts with people who already did.
          We measure how often an introduction leads to both people messaging within 72 hours.
          That tells us a conversation started. In chat details you can privately answer whether
          you would choose to keep talking. Either answer leaves the chat unchanged. You can skip it.
        </p>
        <a
          href="/privacy#matching"
          {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
          className="mt-5 inline-block text-white underline underline-offset-4"
        >
          How we handle matching data
        </a>
      </div>
    </section>
  );
}
