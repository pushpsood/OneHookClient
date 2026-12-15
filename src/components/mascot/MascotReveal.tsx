import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Instagram, Play, X, Youtube } from 'lucide-react';
import { useInView, useReducedMotion } from 'motion/react';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import { ModalDialog } from '../common/ModalDialog';
import { ScienceOrbitBackdrop } from '../science/ScienceOrbitBackdrop';
import { DEFAULT_BRANCHES } from './AiSparkle';
import { AlienScanner } from './AlienScanner';
import './MascotReveal.css';

const VIDEO_URL =
  'https://www.youtube-nocookie.com/embed/Vphot1Wxvx8?autoplay=1&rel=0&modestbranding=1&cc_load_policy=0';
const WATCH_LABEL = 'Click to watch Mr.OneHook explain more about onehook.club';
const SOCIALS = [
  { name: 'Instagram', icon: Instagram, url: 'https://www.instagram.com/mr.onehook' },
  { name: 'YouTube', icon: Youtube, url: 'https://www.youtube.com/@mr.onehook' },
];

/** Four mirrored paths leave the hub. The light at each tip travels toward the
 * viewer before the icon settles, keeping the orbit plane behind the labels. */
function MascotSignals() {
  const gradient = useId();
  const path = 'M0 0 C86 4 120 86 200 100';
  return (
    <div className="oh-signals pointer-events-none absolute inset-0">
      <svg aria-hidden="true" className="absolute size-0">
        <defs>
          <linearGradient id={gradient} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="12%" stopColor="#929ec1" stopOpacity="0" />
            <stop offset="65%" stopColor="#a9b6d6" stopOpacity=".5" />
            <stop offset="100%" stopColor="#fff" stopOpacity=".95" />
          </linearGradient>
        </defs>
      </svg>
      {DEFAULT_BRANCHES.map(({ label, icon: Icon, angle }) => (
        <div key={label} className="oh-ray" data-left={angle < 0} data-up={Math.abs(angle) < 90}>
          <svg
            aria-hidden="true"
            viewBox="0 0 200 100"
            preserveAspectRatio="none"
            className="oh-ray-path"
          >
            <path className="oh-ray-line" d={path} pathLength={1} stroke={`url(#${gradient})`} />
            <path className="oh-ray-light" d={path} pathLength={1} />
          </svg>
          <div className="oh-ray-tip">
            <span className="oh-ray-icon">
              <Icon className="size-4 sm:size-5" aria-hidden="true" strokeWidth={1.6} />
            </span>
            <span className="whitespace-nowrap text-[clamp(10px,2.8vw,14px)] font-medium">
              {label}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function MascotReveal({ focusGalaxy }: { focusGalaxy: boolean }) {
  const marker = useRef<HTMLDivElement>(null);
  const reached = useInView(marker, { once: true });
  const reduce = useReducedMotion();
  const [skipIntro, setSkipIntro] = useState(false);
  const [playing, setPlaying] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const portrait = useRef<HTMLButtonElement>(null);
  const inView = useInView(portrait, { margin: '-64px 0px 0px 0px' });
  const visible = reached || skipIntro || !!reduce;

  // The portrait occupies its space before it appears. Wait for both the reveal
  // and actual intersection, including on a return scroll or keyboard entry.
  useLayoutEffect(() => {
    if (!visible || !inView) return;
    const signal = (detail: boolean) =>
      window.dispatchEvent(new CustomEvent('mrOneHookPortraitToggle', { detail }));
    signal(true);
    return () => {
      signal(false);
    };
  }, [visible, inView]);

  const openVideo = (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget;
    setPlaying(true);
  };
  const closeVideo = () => {
    setPlaying(false);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  };

  return (
    <section
      id="mascot"
      aria-label="Mr.OneHook"
      className="oh-intro relative isolate overflow-hidden text-center text-white"
      data-visible={visible}
      data-instant={skipIntro || !!reduce}
      onFocusCapture={(event) => {
        // Tabbing into the section should never land on an invisible control.
        if (event.target.matches(':focus-visible')) setSkipIntro(true);
      }}
    >
      <div id="mascot-container">
        <div className="oh-stage relative grid place-items-center">
          {/* The marker follows the galaxy's lower edge, independent of the character's scale. */}
          <div ref={marker} aria-hidden="true" className="oh-reveal-marker absolute h-px w-px" />
          <ScienceOrbitBackdrop focused={focusGalaxy}>
            <div id="mascot-core" className="absolute inset-0">
              <MascotSignals />
              <button
                ref={portrait}
                type="button"
                onClick={openVideo}
                aria-label="Watch Mr.OneHook explain OneHook"
                aria-haspopup="dialog"
                {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'mascot' })}
                className="oh-character absolute inset-[10%] block size-[80%] cursor-pointer rounded-full hover:drop-shadow-[0_0_18px_#ff69b447] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              >
                <AlienScanner bare portrait className="size-full" />
              </button>
            </div>
          </ScienceOrbitBackdrop>
        </div>

        <div className="oh-introduction relative flex flex-col items-center px-5 pb-20 sm:pb-24">
          <h3 className="text-3xl font-light tracking-tight sm:text-5xl">
            Meet <span className="font-serif italic">Mr.OneHook</span>
          </h3>
          <p className="mt-4 max-w-[32rem] text-balance text-base leading-relaxed text-white/70 sm:text-lg">
            He’s your AI guide to OneHook. Ask him how matching works or tell him who you’d like to
            meet.
          </p>
          <button
            type="button"
            onClick={openVideo}
            aria-haspopup="dialog"
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'mascot' })}
            className="mt-6 inline-flex max-w-full cursor-pointer items-center gap-3 rounded-full border border-white/25 bg-white/[0.045] py-2.5 pl-2.5 pr-5 text-left text-sm font-medium leading-snug text-white transition-colors hover:border-white/60 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white sm:pr-6"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-gradient-to-b from-white to-[#c9cdd3] text-black">
              <Play className="ml-0.5 size-4" fill="currentColor" aria-hidden="true" />
            </span>
            <span className="text-balance max-[360px]:text-xs">{WATCH_LABEL}</span>
          </button>
          <div
            role="group"
            aria-label="Follow Mr.OneHook"
            className="mt-5 flex flex-col items-center text-white/75 sm:mt-3 sm:flex-row sm:gap-4"
          >
            <span className="text-xs font-medium tracking-wide text-white/60">
              Follow Mr.OneHook
            </span>
            <span aria-hidden="true" className="hidden h-4 w-px bg-white/20 sm:block" />
            <div className="flex items-center gap-5">
              {SOCIALS.map(({ name, icon: Icon, url }) => (
                <a
                  key={name}
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Mr.OneHook on ${name}`}
                  {...trackProps(UiElement.LANDING_SOCIAL_LINK, { value: name.toLowerCase() })}
                  className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
                >
                  <Icon className="size-[18px]" strokeWidth={1.6} aria-hidden="true" />
                  {name}
                </a>
              ))}
            </div>
          </div>
        </div>
      </div>

      <ModalDialog
        open={playing}
        onClose={closeVideo}
        label="OneHook explained"
        className="max-w-[min(56rem,calc(150dvh-6rem))] border-white/20! bg-black! text-white!"
      >
        <button
          type="button"
          onClick={closeVideo}
          {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'mascot_video' })}
          aria-label="Close video"
          className="inline-flex min-h-12 cursor-pointer items-center gap-2 self-end px-5 text-xs font-semibold uppercase tracking-widest hover:text-white/75 focus-visible:outline-2 focus-visible:-outline-offset-4"
        >
          <X className="size-4" aria-hidden="true" /> Close video
        </button>
        <iframe
          src={VIDEO_URL}
          title="OneHook explained"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          className="aspect-video w-full border-0"
        />
      </ModalDialog>
    </section>
  );
}
