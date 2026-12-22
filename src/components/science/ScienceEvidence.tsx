import { ArrowRight, ArrowUpRight, BookOpen, ChevronDown } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { hideMrOneHook } from '../Chatbot/ChatbotWidget';
import { Accent, ENGINE_META, Kicker, pillClass } from './ScienceUi';

const studies = [
  {
    topic: 'Readiness',
    color: ENGINE_META.rhythm.color,
    finding:
      'People who felt ready to commit were more likely to take steps toward starting a relationship.',
    decision:
      'Best fit uses your saved preferences. Recent visits to Discover or Likes can affect the order of eligible profiles.',
    citation: 'Hadden, Agnew & Tan · 2018',
    url: 'https://pubmed.ncbi.nlm.nih.gov/29637847/',
  },
  {
    topic: 'Preferences',
    color: ENGINE_META.meaning.color,
    finding:
      'Across 43 countries, people tended to rate partners who matched their ideals more favorably. The link was modest.',
    decision: 'You decide which preferences are flexible and which ones a person must meet.',
    citation: 'Eastwick et al. · 2025',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12622239/',
  },
  {
    topic: 'Attraction',
    color: ENGINE_META.engagement.color,
    finding:
      'In two speed-dating studies, answers given before the dates failed to predict the unique attraction between two particular people.',
    decision:
      'You see a reason to start a conversation. We never put a percentage on your chemistry.',
    citation: 'Joel, Eastwick & Finkel · 2017',
    url: 'https://journals.sagepub.com/doi/abs/10.1177/0956797617714580',
  },
] as const;

// The relevant paper is available at the decision it informs, as well as in the full reading list.
export function ResearchNote({ topic }: { topic: 'Readiness' | 'Preferences' }) {
  const study = studies.find((s) => s.topic === topic)!;
  return (
    <aside className="science-note" aria-label={topic + ' research'}>
      <BookOpen
        aria-hidden="true"
        className="mt-1 size-[18px] shrink-0 text-[#1F3A6B]"
        strokeWidth={1.6}
      />
      <div>
        <p>
          {topic === 'Readiness'
            ? 'People who felt ready to commit were more likely to pursue a relationship. A recent visit to Discover or Likes doesn’t promise a reply.'
            : 'Across 43 countries, the link between people’s stated ideals and how they rated partners was modest. That’s why we use preferences to order likes and leave the final choice to you.'}
        </p>
        <a
          href={study.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-10 items-center gap-1.5 font-medium text-[#1f3a6b] underline decoration-[#1f3a6b55] underline-offset-4 hover:decoration-current"
          {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
        >
          {study.citation} <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </aside>
  );
}

export function ScienceEvidence() {
  const navigate = useNavigate();
  return (
    <section
      tabIndex={-1}
      id="research"
      {...hideMrOneHook}
      aria-labelledby="research-title"
      className="science-research relative isolate scroll-mt-[69px] bg-[#0a0b10] text-white"
    >
      <div className="mx-auto max-w-[1196px] px-5 sm:px-10">
        <div className="relative z-10 pb-12 pt-16 sm:pt-24">
          <div className="text-center">
            <Kicker dark>Research in practice</Kicker>
            <h2 id="research-title" className="science-title">
              Can a formula predict <Accent dark>chemistry?</Accent>
            </h2>
            <p className="science-lede text-white/75">
              Chemistry is yours to discover. Best fit checks both people’s requirements first, then
              compares preferences in both directions. A good fit for two can outrank a perfect fit
              for one.
            </p>
          </div>
          <div className="mt-12 sm:mt-16">
            <div
              aria-hidden="true"
              className="science-study science-label hidden text-white/60 md:grid"
            >
              <span>Topic</span>
              <span>What researchers found</span>
              <span>Our approach</span>
            </div>
            {studies.map((study, index) => (
              <article
                key={study.topic}
                className="science-study grid border-t border-white/15 py-7 sm:py-9"
              >
                <h3 className="flex items-center gap-3 text-2xl font-light tracking-tight lg:text-[1.8rem]">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 40 40"
                    fill="none"
                    className="size-9 shrink-0"
                    style={{ color: study.color }}
                  >
                    <circle cx="20" cy="20" r="17" stroke="currentColor" opacity=".35" />
                    <circle cx="20" cy="20" r="11" stroke="currentColor" strokeDasharray="1 3" />
                    <circle cx="20" cy="20" r="3" fill="currentColor" />
                    <circle
                      cx="20"
                      cy="3"
                      r="3"
                      fill="currentColor"
                      transform={`rotate(${35 + index * 110} 20 20)`}
                    />
                  </svg>
                  {study.topic}
                </h3>
                <div>
                  <p className="text-[15px] leading-relaxed text-white/80">{study.finding}</p>
                  <a
                    className="mt-1 inline-flex min-h-10 items-center gap-1.5 text-[13px] font-medium underline decoration-white/25 underline-offset-4 transition-colors hover:decoration-current"
                    style={{ color: study.color }}
                    {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                    href={study.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {study.citation} <ArrowUpRight className="size-4" aria-hidden="true" />
                  </a>
                </div>
                <p className="text-[15px] leading-relaxed text-white/80">
                  <span className="science-label mb-1.5 block text-white/60 md:hidden">
                    At OneHook
                  </span>
                  {study.decision}
                </p>
              </article>
            ))}
          </div>
          <div className="science-notes">
            <details>
              <summary {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}>
                How do we know if an introduction worked? <ChevronDown aria-hidden="true" />
              </summary>
              <p>
                We check whether you both send a message within 72 hours of the chat opening. You
                can still reply later. Messages from both people tell us a conversation started. They can’t
                tell us whether you felt a connection.
              </p>
              <p>
                When both people opt in to research, we can compare groups of introductions
                with similar Best fit scores. We check whether patterns hold for a later group
                of people before considering a change to the order. Your required preferences
                still apply. We don’t read chat text for this research.
              </p>
              <p>
                In chat details, you can tell us if you’d keep talking. Your feedback is optional,
                stays private and won’t affect your chat or ranking.
              </p>
            </details>
            <a
              href="/privacy#matching"
              {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
              className="mt-2 inline-flex min-h-11 items-center gap-2 text-sm text-white/80 underline decoration-white/30 underline-offset-4 hover:text-white"
            >
              How we handle matching data <ArrowRight aria-hidden="true" className="size-4" />
            </a>
          </div>
        </div>

        <div className="science-finale relative isolate">
          <div className="science-date" aria-hidden="true">
            <img loading="lazy" alt="" width="1920" height="1080" src="/media/science-date.jpg" />
          </div>
          <div className="w-full pb-16 pt-64 md:py-32">
            <p className="science-title max-w-[12em]">
              Make time for
              <br />
              <Accent dark>one person.</Accent>
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => navigate('/#get-app')}
                {...trackProps(UiElement.LANDING_OPEN_IN_APP)}
                className={pillClass('solid-light')}
              >
                Get OneHook <ArrowRight className="size-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => navigate('/#philosophy')}
                {...trackProps(UiElement.LANDING_HOME_LINK)}
                className={pillClass('ghost-light')}
              >
                Our philosophy
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
