import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUpRight, Instagram, Play, Plus, X, Youtube } from 'lucide-react';
import { ModalDialog } from '../components/common/ModalDialog';
import { UiElement } from '../lib/analytics/generated/telemetryCatalog';
import { trackProps } from '../lib/analytics/uiTracking';
import { brand } from '../lib/brand';
import { Chat } from './Chat';
import { Pricing } from './Pricing';

const site = 'https://onehook.club';
const questions = [
  [
    'Can I use Mr.OneHook on its own?',
    'I’m an independent AI companion. You can chat with me inside OneHook today. A standalone version is in development.',
  ],
  [
    'What can I ask you here?',
    'Ask me how OneHook works, what a hook is or which features come with a membership. Here on the website, I can answer questions about the club. I can’t see your profile or private chats.',
  ],
  [
    'Can you help me meet someone?',
    'In the app, turn on matching and tell me what you’re looking for. Try “I’d love to meet someone who spends Sundays hiking.” With Infinity, I can suggest profiles in Discover. You decide who to like, and it takes a like from both of you to connect.',
  ],
  [
    'What if I don’t know what to say?',
    'Ask me in OneHook for an opener based on something you noticed. If they love old movies, try “Which film would you give anything to see for the first time again?” You can change every word before you send it.',
  ],
  [
    'Can you read my messages?',
    'Your chats and calls with a match are end-to-end encrypted. If you ask me for help with a conversation in the app, you review and confirm which messages to share for that answer. Your match can keep their messages out.',
  ],
  [
    'How do I join OneHook?',
    'Ask a member for an invite, then use the OneHook mobile app to set up your account. Already a member? You can sign in on the web.',
  ],
];

const examples = [
  'plan a weekend getaway.',
  'suggest a spot for dinner.',
  'talk through a tough day.',
  'help you navigate dating.',
  'find a kinder way to say it.',
];

function ConversationIdeas() {
  const [current, setCurrent] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!motion) return;
    const sync = () => setReducedMotion(motion.matches);
    sync();
    motion.addEventListener('change', sync);
    return () => motion.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (reducedMotion) return;
    const timer = window.setInterval(() => setCurrent((i) => (i + 1) % examples.length), 3600);
    return () => window.clearInterval(timer);
  }, [reducedMotion]);

  return (
    <p className="ideas">
      Ask me to{' '}
      <span className="ideas-list" aria-live="off">
        {examples.map((example, index) => (
          <span key={example} aria-hidden={index !== current}>
            {example}
          </span>
        ))}
      </span>
    </p>
  );
}

function Guide() {
  const [active, setActive] = useState<number | null>(0);
  return (
    <section className="guide" aria-labelledby="guide-heading">
      <h2 id="guide-heading">Get to know me</h2>
      {questions.map(([question, answer], index) => (
        <div className="question" key={question}>
          <h3>
            <button
              type="button"
              aria-expanded={active === index}
              aria-controls={'answer-' + index}
              {...trackProps(UiElement.LANDING_DEMO_INTERACT, {
                value: 'how_it_works_step',
                index,
              })}
              onClick={() => setActive(active === index ? null : index)}
            >
              {question}
              <Plus size={21} aria-hidden />
            </button>
          </h3>
          <p id={'answer-' + index} hidden={active !== index}>
            {answer}
          </p>
        </div>
      ))}
      <a className="pill dark" href={site + '/login'} {...trackProps(UiElement.LANDING_LOGIN)}>
        Sign in to OneHook <ArrowUpRight aria-hidden size={17} />
      </a>
    </section>
  );
}

export function Introduction({ pricing = false }: { pricing?: boolean }) {
  const [playing, setPlaying] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  function closeVideo() {
    setPlaying(false);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }
  return (
    <>
      <header>
        <div className="brands">
          <a href="/" aria-label="Mr.OneHook" {...trackProps(UiElement.LANDING_HOME_LINK)}>
            <img className="header-mascot" src="/hello.webp" width="36" height="36" alt="" />
          </a>
          <X aria-hidden strokeWidth={1.5} />
          <a
            href={site + '/'}
            className="wordmark"
            aria-label="OneHook"
            {...trackProps(UiElement.LANDING_HOME_LINK)}
          >
            <img src={brand.light.compact} width="36" height="36" alt="" />
            ONEHOOK.
          </a>
        </div>
        <nav aria-label="OneHook">
          {pricing ? (
            <a className="page-link" href="/" {...trackProps(UiElement.LANDING_HOME_LINK)}>
              Meet Mr.OneHook
            </a>
          ) : (
            <>
              <a
                className="page-link"
                href="/pricing"
                {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'pricing' })}
              >
                Pricing
              </a>
              <span className="divider" aria-hidden />
              <button
                className="watch"
                ref={opener}
                type="button"
                aria-haspopup="dialog"
                aria-label="Watch intro"
                onClick={() => setPlaying(true)}
                {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'mascot' })}
              >
                <Play fill="currentColor" aria-hidden size={14} />
                <span>
                  <span className="watch-prefix">Watch </span>intro
                </span>
              </button>
            </>
          )}
          <span className="divider availability-divider" aria-hidden />
          <a
            className="availability"
            href={site + '/'}
            {...trackProps(UiElement.LANDING_HOME_LINK)}
          >
            Available exclusively on{' '}
            <strong>
              OneHook <ArrowUpRight aria-hidden size={15} />
            </strong>
          </a>
        </nav>
      </header>
      {pricing ? (
        <Pricing />
      ) : (
        <main>
          <section className="hero" aria-labelledby="hello">
            <div className="greeting">
              <div className="portrait-scene">
                <img
                  className="portrait"
                  src="/hello.webp"
                  alt="Mr.OneHook waves hello"
                  width="720"
                  height="720"
                  fetchPriority="high"
                />
              </div>
              <h1 id="hello">
                Hi, I’m{' '}
                <span>
                  Mr.OneHook<span className="dot">.</span>
                </span>
              </h1>
              <ConversationIdeas />
              <Chat />
            </div>
            <a
              href="#onehook"
              className="learn pill"
              {...trackProps(UiElement.LANDING_SECTION_NAV, { value: 'philosophy' })}
            >
              Learn more <ArrowDown size={16} aria-hidden />
            </a>
          </section>
          <section className="story" id="onehook" aria-labelledby="onehook-title">
            <div>
              <div className="copy">
                <h2 id="onehook-title">
                  One connection.
                  <br />
                  Zero distractions<span className="dot">.</span>
                </h2>
                <p>
                  OneHook is a dating club where you start with one active connection. We call it a
                  hook.
                </p>
                <p>
                  When you both like each other, you get a private space to talk, trade voice notes
                  or make a video call. While you get to know each other, new introductions pause.
                </p>
                <a
                  href={site + '/science'}
                  className="pill dark"
                  {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'science' })}
                >
                  See how matching works <ArrowUpRight aria-hidden size={18} />
                </a>
              </div>
              <div className="collaboration" role="img" aria-label="OneHook × Mr.OneHook">
                <img src={brand.light.compact} width="38" height="36" alt="" loading="lazy" />
                <X aria-hidden strokeWidth={1.3} />
                <img src="/invitation.webp" width="900" height="900" alt="" loading="lazy" />
                <span>OneHook</span>
                <span>Mr.OneHook</span>
              </div>
            </div>
          </section>
          <Guide />
        </main>
      )}
      <footer>
        <a className="copyright" href={site + '/'} {...trackProps(UiElement.LANDING_HOME_LINK)}>
          © OneHook
        </a>
        <a href={site + '/privacy'} {...trackProps(UiElement.LANDING_POLICY_LINK)}>
          Privacy
        </a>
        <a href={site + '/terms'} {...trackProps(UiElement.LANDING_POLICY_LINK)}>
          Terms
        </a>
        <a
          href={site + '/contact'}
          {...trackProps(UiElement.LANDING_NAV_LINK, { value: 'contact' })}
        >
          Contact
        </a>
        <span className="divider" aria-hidden />
        <a
          href="https://www.instagram.com/mr.onehook"
          aria-label="Mr.OneHook on Instagram"
          {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: 'instagram' })}
        >
          <Instagram size={19} />
        </a>
        <a
          href="https://www.youtube.com/@mr.onehook"
          aria-label="Mr.OneHook on YouTube"
          {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: 'youtube' })}
        >
          <Youtube size={22} />
        </a>
      </footer>
      <ModalDialog open={playing} onClose={closeVideo} label="OneHook explained" className="film">
        <div className="dialog-bar">
          <a
            href="https://www.youtube.com/watch?v=Vphot1Wxvx8"
            target="_blank"
            rel="noreferrer"
            {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: 'youtube' })}
          >
            Watch on YouTube <ArrowUpRight size={16} />
          </a>
          <button
            className="close"
            type="button"
            onClick={closeVideo}
            aria-label="Close video"
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'mascot_video' })}
          >
            <X size={20} />
          </button>
        </div>
        <iframe
          title="Mr.OneHook introduces OneHook"
          allow="autoplay; encrypted-media; picture-in-picture"
          src="https://www.youtube-nocookie.com/embed/Vphot1Wxvx8?autoplay=1&rel=0"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </ModalDialog>
    </>
  );
}
