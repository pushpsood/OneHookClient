import { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  Mail,
  ArrowRight,
  ChevronDown,
  Heart,
  Languages,
  MapPin,
  Music2,
  RotateCcw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { ResearchNote } from './ScienceEvidence';
import { Accent, Kicker, pillClass } from './ScienceUi';
import {
  exampleIntroductions,
  initialSettings,
  isha,
  tara,
  viewer,
  type Candidate,
} from './science-example';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { hideMrOneHook } from '../Chatbot/ChatbotWidget';

const MIN_KM = 1;
const MAX_KM = 10;

export function useBestFitExample() {
  const [settings, setSettings] = useState(initialSettings);
  const { priority, radius, requireMarriage } = settings;
  const choices = exampleIntroductions(priority, radius, requireMarriage);
  const eligible = choices.filter((c) => c.fits);
  return { settings, setSettings, choices, first: eligible[0]?.profile, count: eligible.length };
}

function Portrait({ person }: { person: typeof viewer | Candidate }) {
  return (
    <>
      <img src={person.photo} alt="" data-portrait={person.name} />
      <span className="science-photo-caption">
        {person.name}
        <span>, {person.age}</span>
      </span>
    </>
  );
}

// The arrow denotes a pending like. A heart appears only after the explicit like-back action.
function People({ first, connected }: { first?: Candidate; connected: boolean }) {
  const reduce = useReducedMotion();
  return (
    <div className="science-pair" aria-hidden="true" data-connected={connected}>
      <svg
        viewBox="0 0 530 310"
        fill="none"
        className="absolute inset-0 size-full"
        aria-hidden="true"
      >
        {[0, 1, 2].map((i) => (
          <ellipse
            key={i}
            cx="265"
            cy="155"
            rx={258 - i * 18}
            ry={115 - i * 8}
            transform="rotate(-11 265 155)"
            stroke="#526c9b"
            strokeOpacity=".25"
            strokeDasharray={i === 1 ? '1.5 5' : undefined}
          />
        ))}
        <circle cx="20" cy="171" r="3" fill="#9fb1e8" />
        <circle cx="507" cy="111" r="4" fill="#e3a6ae" />
      </svg>
      <div className="science-photo science-owner">
        <Portrait person={viewer} />
      </div>
      <div className="science-photo science-incoming">
        <motion.div
          key={first?.name ?? 'empty'}
          className="relative size-full overflow-hidden rounded-[inherit]"
          initial={reduce ? false : { opacity: 0.35, scale: 0.94 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.35, ease: 'easeOut' }}
        >
          {first ? (
            <Portrait person={first} />
          ) : (
            <div className="grid size-full place-items-center bg-[#eef1f5] text-slate-500">
              <Search className="size-1/4" strokeWidth={1} />
            </div>
          )}
        </motion.div>
      </div>
      {first && (
        <span className="science-connection">
          {connected ? (
            <Heart className="size-[46%]" fill="currentColor" />
          ) : (
            <Mail className="size-[45%]" strokeWidth={1.6} />
          )}
        </span>
      )}
    </div>
  );
}

function Conversation({ person, onReplay }: { person: Candidate; onReplay: () => void }) {
  const reduce = useReducedMotion();
  return (
    <div>
      <p className="science-label text-slate-600">Sample conversation</p>
      <ol className="my-5 flex flex-col gap-2" aria-label="Fictional messages">
        {person.messages.map(({ me, t }, i) => (
          <motion.li
            key={t}
            initial={reduce ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.32, duration: 0.28 }}
            className={
              'max-w-[88%] rounded-[1.25rem] px-4 py-2.5 text-sm leading-relaxed ' +
              (me
                ? 'self-end rounded-br-sm bg-[#1f3a6b] text-white'
                : 'self-start rounded-bl-sm bg-[#eff1f4]')
            }
          >
            <span className="sr-only">{me ? viewer.name : person.name} says </span>
            {t}
          </motion.li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to="/#get-app"
          {...trackProps(UiElement.LANDING_OPEN_IN_APP)}
          className={pillClass('solid-dark')}
        >
          Get OneHook <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 px-2 text-sm text-slate-600 hover:text-black"
          onClick={onReplay}
          {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
        >
          <RotateCcw aria-hidden="true" className="size-4" /> Replay demo
        </button>
      </div>
    </div>
  );
}

type Model = ReturnType<typeof useBestFitExample>;

function Explanation({ example }: { example: Model }) {
  const { first, count, settings } = example;
  if (!first)
    return (
      <>Try a distance of {settings.requireMarriage ? isha.distance : tara.distance} km or more.</>
    );
  if (settings.requireMarriage)
    return (
      <>Aarav and Isha chose marriage. Tara chose partnership, so her like stays out of Best fit.</>
    );
  if (count === 1)
    return <>Tara is within range. Isha is {isha.distance} km away, outside Aarav’s limit.</>;
  return first === isha ? (
    <>They both love live music. Aarav gave shared interests extra weight.</>
  ) : (
    <>They both speak Hindi. Aarav gave a shared language extra weight.</>
  );
}

export function ScienceBestFit({ example }: { example: Model }) {
  const { settings, setSettings, choices, first, count } = example;
  const { priority, requireMarriage, radius } = settings;
  const [connected, setConnected] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const positionDemo = () => {
    const el = stage.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (el.getBoundingClientRect().top < 69)
      el.scrollIntoView({ block: 'start', behavior: reduce ? 'instant' : 'smooth' });
  };
  const replay = () => {
    setConnected(false);
    setSettings(initialSettings);
    positionDemo();
  };
  return (
    <section
      tabIndex={-1}
      id="best-fit"
      {...hideMrOneHook}
      aria-labelledby="fit-heading"
      className="science-fit relative isolate scroll-mt-[69px] bg-white px-5 pb-12 pt-16 sm:px-8 sm:pb-14 sm:pt-24"
    >
      <div className="mx-auto max-w-[1100px]">
        <div className="text-center">
          <Kicker>Best fit · Interactive demo</Kicker>
          <h2 id="fit-heading" className="science-title">
            Four likes. <Accent>One conversation.</Accent>
          </h2>
          <p className="science-lede">
            {connected && first ? (
              <>
                Best fit brought {first.name}’s like to Aarav’s attention. They chose each other.
                Here’s how their conversation might begin.
              </>
            ) : (
              'Four women in Delhi have liked Aarav. Change his preferences, then choose whether to like someone back.'
            )}
          </p>
        </div>

        <div
          ref={stage}
          tabIndex={-1}
          role="group"
          aria-label="Aarav’s fictional likes"
          className="science-demo"
        >
          <div className="min-w-0 text-center">
            <People first={first} connected={connected} />
            <div role="status" aria-atomic="true" className="science-result">
              <p className="science-label flex items-center justify-center gap-1.5 text-slate-600">
                {connected ? (
                  'Both liked each other'
                ) : first ? (
                  <>
                    {count} {count === 1 ? 'eligible like' : 'eligible likes'} ·{' '}
                    <MapPin className="size-3.5" aria-hidden="true" /> {first.distance} km away
                  </>
                ) : (
                  'No eligible likes'
                )}
              </p>
              <h3 className="mt-2 text-balance text-2xl font-light tracking-tight sm:text-[1.85rem]">
                {connected && first ? (
                  <>
                    Aarav and <Accent>{first.name}</Accent> can chat.
                  </>
                ) : first ? (
                  <>
                    <Accent>{first.name}</Accent> appears first.
                  </>
                ) : (
                  'Both sets of limits apply.'
                )}
              </h3>
              <p className="mx-auto mt-1 max-w-[22rem] text-pretty text-sm leading-relaxed text-slate-600">
                {connected ? (
                  'Both had opted in and were available when Aarav liked her back.'
                ) : (
                  <Explanation example={example} />
                )}
              </p>
            </div>
          </div>
          {connected && first ? (
            <Conversation person={first} onReplay={replay} />
          ) : (
            <div className="min-w-0">
              <h3 className="text-xl font-medium tracking-tight sm:text-2xl" id="example-priority">
                What matters more to Aarav?
              </h3>
              <div
                role="group"
                aria-labelledby="example-priority"
                className="mt-4 flex gap-1 rounded-full bg-[#eff1f4] p-1"
              >
                {(['interest', 'language'] as const).map((p) => {
                  const Icon = p === 'interest' ? Music2 : Languages;
                  return (
                    <button
                      key={p}
                      type="button"
                      {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                      aria-pressed={priority === p}
                      onClick={() => setSettings({ ...settings, priority: p })}
                      className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-2 text-sm font-medium text-slate-600 transition-colors hover:text-black aria-pressed:bg-[#101623] aria-pressed:text-white max-[360px]:text-xs"
                    >
                      <Icon className="size-4 max-[360px]:hidden" aria-hidden="true" />
                      {p === 'interest' ? 'Shared interests' : 'Language'}
                    </button>
                  );
                })}
              </div>
              <div className="mt-5 flex items-center justify-between gap-3">
                <label htmlFor="example-distance" className="text-[15px] font-medium">
                  Aarav’s distance limit
                </label>
                <span className="font-serif text-2xl italic tabular-nums text-[#1F3A6B]">
                  {radius} km
                </span>
              </div>
              <input
                id="example-distance"
                className="science-distance"
                type="range"
                min={MIN_KM}
                max={MAX_KM}
                step={1}
                style={{
                  backgroundSize: ((radius - MIN_KM) / (MAX_KM - MIN_KM)) * 100 + '% 3px, 100% 3px',
                }}
                aria-valuetext={radius + (radius === 1 ? ' kilometre' : ' kilometres')}
                value={radius}
                onChange={(e) => setSettings({ ...settings, radius: Number(e.target.value) })}
                data-track-exempt="continuous: demonstration slider changes continuously"
              />
              <label className="flex min-h-14 cursor-pointer items-center justify-between gap-3 border-t border-black/10 py-3 text-[15px] font-medium">
                Require marriage as a shared goal
                <input
                  type="checkbox"
                  className="science-switch"
                  checked={requireMarriage}
                  {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                  onChange={(e) => setSettings({ ...settings, requireMarriage: e.target.checked })}
                />
              </label>
              <button
                type="button"
                {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                onClick={
                  first
                    ? () => {
                        setConnected(true);
                        positionDemo();
                      }
                    : replay
                }
                className={pillClass('solid-dark') + ' mt-4 min-h-12 w-full'}
              >
                {first ? (
                  <>
                    <Heart aria-hidden="true" className="size-4" /> Like {first.name} back
                  </>
                ) : (
                  <>
                    <RotateCcw aria-hidden="true" className="size-4" />
                    Reset demo
                  </>
                )}
              </button>
              <p className="mt-3 text-center text-xs leading-relaxed text-slate-600">
                Fictional profiles. Nothing is sent.
              </p>
            </div>
          )}
        </div>
        <div className="science-notes mt-8 sm:mt-12">
          <details>
            <summary {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}>
              {connected
                ? 'Review the four original likes'
                : 'See all four likes and their reasons'}{' '}
              <ChevronDown aria-hidden="true" />
            </summary>
            <ol className="grid gap-x-10 sm:grid-cols-2">
              {choices.map((person, index) => (
                <motion.li
                  key={person.name}
                  layout={reduce ? false : 'position'}
                  transition={{ duration: reduce ? 0 : 0.32 }}
                  className="flex items-start gap-3 border-t border-black/10 py-4"
                >
                  <span
                    className="grid size-8 shrink-0 place-items-center rounded-full bg-[#eff1f4] font-serif italic text-[#1f3a6b]"
                    aria-hidden="true"
                  >
                    {person.name[0]}
                  </span>
                  <div className="flex-1 text-sm leading-relaxed">
                    <strong className="font-semibold">{person.name}</strong> · {person.distance} km
                    away
                    <p className="text-slate-600">{person.explanation}</p>
                  </div>
                  <span className="mt-1 text-xs font-medium text-[#1f3a6b]">
                    {person.fits ? '#' + (index + 1) : 'Hidden'}
                  </span>
                </motion.li>
              ))}
            </ol>
            <p>
              <ShieldCheck aria-hidden="true" className="mr-1.5 inline size-4" />
              Only the demo reveals excluded likes and private limits. In the app, you see
              qualifying likes with a reason for each.
            </p>
          </details>
          <details>
            <summary {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}>
              How does Best fit decide the order? <ChevronDown aria-hidden="true" />
            </summary>
            <p>
              With a free conversation slot, opt in for up to 72 hours. Only likes sent during the
              sender’s current window qualify. Either person can stop at any time.
            </p>
            <p>
              Both people’s requirements come first. We then compare preferences in both directions.
              A priority counts twice in this example. Aarav meets one of Isha’s two preferences and
              one of Tara’s, so his priority breaks the tie.
            </p>
            <p>
              We combine the two results using a harmonic mean, which gives more influence to the
              lower result. Boosts, roses and traditional compatibility add no weight here. We show
              the first three qualifying likes and let you ask for more.
            </p>
            <p>
              You can pass or like back. We check that both people still have space and permission
              to start a conversation before opening a chat.
            </p>
          </details>
        </div>
        <ResearchNote topic="Preferences" />
      </div>
    </section>
  );
}
