import { ArrowDownRight } from 'lucide-react';
import { hideMrOneHook } from '../Chatbot/ChatbotWidget';
import type { Candidate } from './science-example';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { Accent, ENGINE_META, type ChapterDef, type ScienceChapterId } from './ScienceUi';

const OVERVIEW_DETAILS: Record<ScienceChapterId, { body: string; color: string }> = {
  signal: { body: 'What does a view tell us?', color: ENGINE_META.engagement.color },
  journey: { body: 'Where does a like go?', color: ENGINE_META.rhythm.color },
  minds: { body: 'What shapes Discover?', color: ENGINE_META.meaning.color },
  time: { body: 'Who decides you’re ready?', color: ENGINE_META.rhythm.color },
  'mr-onehook': { body: 'How can Mr.OneHook help?', color: ENGINE_META.wish.color },
  promises: { body: 'What stays private?', color: ENGINE_META.taste.color },
};

export function ScienceOverview({
  person,
  chapters,
  onSelect,
}: {
  person?: Candidate;
  chapters: readonly ChapterDef[];
  onSelect: (id: ScienceChapterId) => void;
}) {
  return (
    <section
      {...hideMrOneHook}
      tabIndex={-1}
      id="science-overview"
      aria-labelledby="science-overview-title"
      className="science-index scroll-mt-[69px] px-5 pb-28 pt-16 sm:px-10 md:pb-40 md:pt-24"
    >
      <img src="/media/aerial-view-of-the-city-in-the-fog-5ZBZNUT-1600.jpg" alt="" loading="lazy" />
      <div className="mx-auto grid max-w-[1100px] items-center gap-12 md:grid-cols-[1fr_1fr] md:gap-[9%]">
        <div>
          <p className="science-label text-white/75">Inside Discover</p>
          <h2 id="science-overview-title" className="science-title">
            Before the <br className="hidden md:block" />
            <Accent dark>first like</Accent>
          </h2>
          <p className="science-lede">
            {person ? (
              <>In a city of strangers, how might {person.name} and Aarav find each other?</>
            ) : (
              'No likes fit Aarav’s limits right now.'
            )}{' '}
            Discover can suggest a profile before either person sends a like.
          </p>
        </div>
        <nav aria-label="How matching works">
          <ol className="divide-y divide-white/20 border-y border-white/20">
            {chapters.map((chapter) => {
              const details = OVERVIEW_DETAILS[chapter.id];
              return (
                <li key={chapter.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(chapter.id)}
                    {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_chapter' })}
                    className="group flex h-full min-h-14 w-full items-center gap-3 py-3 text-left sm:gap-5 sm:py-[1.1rem]"
                    aria-label={`Chapter ${chapter.number}, ${chapter.title}. ${details.body}`}
                  >
                    <span className="font-mono text-xs" style={{ color: details.color }}>
                      {chapter.number}
                    </span>
                    <span className="flex-1">
                      <span className="block text-[15px] tracking-tight sm:text-lg">
                        {details.body}
                      </span>
                    </span>
                    <ArrowDownRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-white/75 motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5 motion-safe:group-hover:translate-y-0.5"
                    />
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </div>
    </section>
  );
}
