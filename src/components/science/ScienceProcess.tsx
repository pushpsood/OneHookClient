import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { motion, useInView, useReducedMotion } from 'motion/react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Clock3,
  Eye,
  Heart,
  MessageCircle,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ResearchNote } from './ScienceEvidence';
import { isha, type Candidate } from './science-example';
import { AlienScanner } from '../mascot/AlienScanner';
import { hideMrOneHook } from '../Chatbot/ChatbotWidget';
import { UiElement, trackProps } from '../../lib/analytics/analytics';
import {
  BRAND,
  ENGINE_META,
  ENGINE_ORDER,
  type ChapterDef,
  type ScienceChapterId,
} from './ScienceUi';
import { ROUTES, type EngineId, type SignalKind } from './science-model';

const EASE = [0.22, 1, 0.36, 1] as const;

const MOMENTS = [
  {
    id: 'view',
    label: 'A view',
    detail: 'A view tells us you opened a profile. Only tapping Like sends a like.',
    Icon: Eye,
  },
  {
    id: 'swipe',
    label: 'A like',
    detail: 'A like lets someone know you are interested.',
    Icon: Heart,
  },
  {
    id: 'chat',
    label: 'A reply',
    detail: 'We can count replies without reading the conversation.',
    Icon: MessageCircle,
  },
] as const satisfies readonly { id: SignalKind; label: string; detail: string; Icon: typeof Eye }[];

const SIGNAL_CHOICES = [
  { id: 'view', label: 'View' },
  { id: 'swipe', label: 'Like' },
  { id: 'session', label: 'Session' },
  { id: 'chat', label: 'Reply' },
  { id: 'profile', label: 'Profile' },
  { id: 'ask', label: 'Ask' },
  { id: 'birth', label: 'Birth' },
] as const satisfies readonly { id: SignalKind; label: string }[];

const MIND_COPY: Record<EngineId, { question: string; answer: string }> = {
  engagement: {
    question: 'What did you do?',
    answer: 'A view and a like are recorded as different actions.',
  },
  rhythm: {
    question: 'When are you active?',
    answer: 'Activity patterns can describe visits. Only you can tell us you’re ready.',
  },
  meaning: {
    question: 'Who are you in words?',
    answer: 'Discover can compare the meaning of what you write in your profiles.',
  },
  taste: {
    question: 'Who keeps catching your eye?',
    answer: 'Your choices can shape future suggestions. Skipped profiles may be excluded.',
  },
  wish: {
    question: 'Who did you ask for?',
    answer: 'Mr.OneHook uses your request to look for profiles that fit what you asked for.',
  },
  tradition: {
    question: 'Do cultural preferences matter to you?',
    answer:
      'If you share birth details, traditional compatibility may influence Discover. It has no scientific role in predicting attraction and no weight in Best fit.',
  },
};

const PATTERNS = [
  {
    id: 'early',
    label: 'Opt in',
    title: 'Choose a window',
    body: 'In Likes, choose Best fit. You need a free chat slot to opt in for up to 72 hours.',
  },
  {
    id: 'steady',
    label: 'Receive a like',
    title: 'Check both sets of limits',
    body: 'Someone who opted in likes you during their current window. You both meet each other’s requirements.',
  },
  {
    id: 'ready',
    label: 'Like back',
    title: 'Confirm the conversation',
    body: 'You make the final choice. We check availability again before opening a conversation.',
  },
] as const;

const WISHES = [
  {
    id: 'reader',
    label: 'Books',
    ask: 'Someone who enjoys reading.',
    evidence: {
      Isha: 'Isha writes about books she’s trying to finish.',
      Tara: 'Tara says she reads Hindi poetry.',
    },
  },
  {
    id: 'outside',
    label: 'Hiking',
    ask: 'Someone who enjoys weekend hikes.',
    evidence: { Isha: null, Tara: 'Tara mentions planning weekend hikes.' },
  },
  {
    id: 'music',
    label: 'Live music',
    ask: 'Someone to go to gigs with.',
    evidence: { Isha: 'Isha lists live music as an interest.', Tara: null },
  },
] as const;

const PROMISES = [
  ['Words stay yours', 'We don’t use the words in your private match chats to rank introductions.'],
  [
    'Only what is needed',
    'Your goal and priorities stay off your card. A person who requires a shared goal may still infer yours.',
  ],
  ['You can stop', 'Leaving Best fit removes your active window, goal and priority settings.'],
  ['How we check our suggestions', 'We count how often people who opt in start a conversation within seven days and both send a message within 72 hours of connecting. That tells us whether a conversation started. Only you can say whether you wanted it to continue. Private feedback is optional.'],
  ['A reason to look', 'You see a reason for each introduction. Your score stays private.'],
] as const;

interface ProcessState {
  active: ScienceChapterId;
  signal: SignalKind;
  mind: EngineId;
  pattern: (typeof PATTERNS)[number]['id'];
  wish: (typeof WISHES)[number]['id'];
  pulse: number;
  erasing: boolean;
}

interface SceneProps extends ProcessState {
  person?: Candidate;
  reduce: boolean;
  chapters: readonly ChapterDef[];
  onJump: (chapter: ScienceChapterId | 'science-overview' | 'research') => void;
  onMind: (mind: EngineId) => void;
}

/* ── Diagram geometry (viewBox units) ─────────────────────────────────────────
 * The input lane runs left to right through A moment → Check → OneHook and nothing else sits on
 * it. Three minds sit above the centre (labels above them) and three below (labels below), so no
 * route ever crosses a label. The right side is the output lane: the pattern timeline in "Time"
 * and the introduction card in "Mr OneHook". Every label size below is the largest the geometry
 * was checked against, so text can grow on small screens without colliding. */
const VIEW_W = 660;
const VIEW_H = 470;
const SCENE_CX = 350;
const SCENE_CY = 220;
const RING = 58;
const MOMENT = { x: 60, y: 220 };
const CHECK = { x: 127, y: 220 };
const CARD = { x: 488, y: 150, w: 164, h: 140 };
const AXIS = { x0: 432, step: 30, count: 7 };
/** Centre of the lane between Check (its largest ring) and OneHook's ring. */
const SORT_X = (CHECK.x + 22 + SCENE_CX - RING - 6) / 2;
const BOUNDARY = { x: 2, y: 4, w: 656, h: 456, r: 120 };

const MIND_POSITIONS: Record<EngineId, { x: number; y: number }> = {
  tradition: { x: 180, y: 80 },
  engagement: { x: 350, y: 62 },
  rhythm: { x: 520, y: 80 },
  wish: { x: 180, y: 362 },
  meaning: { x: 350, y: 380 },
  taste: { x: 520, y: 362 },
};
const LABEL_ABOVE: ReadonlySet<EngineId> = new Set<EngineId>(['tradition', 'engagement', 'rhythm']);

/**
 * Sizes in viewBox units for the drawn scale `s` (rendered px per unit). Text aims for a legible
 * on-screen size but is clamped to the range the layout above was designed for.
 */
function sceneMetrics(s: number) {
  const k = s > 0 ? s : 1;
  const u = (px: number, min: number, max: number) => Math.min(max, Math.max(min, px / k));
  return {
    label: u(10, 10, 20),
    title: u(11.5, 13, 20),
    note: u(9, 10, 14),
    minor: u(8.5, 9, 16),
    cardHead: u(7.5, 8, 13),
    cardName: u(10.5, 11, 18),
    cardNote: u(9, 9, 15),
    node: u(7, 12, 15),
    moment: u(15, 26, 32),
    check: u(10, 18, 22),
    dot: u(3.5, 3.5, 6),
    showNotes: k >= 0.6,
  };
}

function routePath(engine: EngineId, end: number) {
  const p = MIND_POSITIONS[engine];
  const dx = p.x - SCENE_CX;
  const dy = p.y - SCENE_CY;
  const length = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / length;
  const uy = dy / length;
  const startX = SCENE_CX + ux * (RING + 4);
  const startY = SCENE_CY + uy * (RING + 4);
  const endX = p.x - ux * end;
  const endY = p.y - uy * end;
  return `M${startX} ${startY} C ${startX + dx * 0.3} ${startY + dy * 0.12}, ${endX - dx * 0.2} ${endY - dy * 0.18}, ${endX} ${endY}`;
}

/** Fits the 660×470 drawing plus its caption inside the box on both axes (never wider than
 * 760px), so the drawing and its caption stay together as one centred group. */
function useFittedWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    const caption = captionRef.current;
    if (!el || !caption) return;
    const measure = () => {
      const { width: w, height: h } = el.getBoundingClientRect();
      const free = h - caption.getBoundingClientRect().height;
      const next = Math.floor(Math.max(0, Math.min(w, (free * VIEW_W) / VIEW_H, 760)));
      setWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(caption);
    return () => ro.disconnect();
  }, []);
  return { ref, captionRef, width };
}

const uppercase = { letterSpacing: '0.12em' } as const;

/** Stacked layout: the sticky diagram takes the drawing's natural height plus its caption, capped
 * so the step text below always keeps more than half of the screen. */
const SCENE_VARS = {
  '--scene-h': `min(39svh, calc((100vw - 2rem) * ${VIEW_H / VIEW_W} + 4rem))`,
} as CSSProperties;

/** One persistent diagram. Scrolling changes emphasis; it never remounts into another card. */
function ProcessScene({
  person,
  active,
  signal,
  mind,
  pattern,
  wish,
  pulse,
  erasing,
  reduce,
  chapters,
  onJump,
  onMind,
}: SceneProps) {
  const position = chapters.findIndex((c) => c.id === active);
  const previous = chapters[position - 1];
  const next = chapters[position + 1];
  const targets = ROUTES[signal];
  const selectedWish = WISHES.find((w) => w.id === wish) ?? WISHES[0];
  const suggestion = person && selectedWish.evidence[person.name] ? person : undefined;
  const patternIndex = PATTERNS.findIndex((p) => p.id === pattern);
  const sceneOpacity = erasing ? 0.08 : 1;
  const { ref: boxRef, captionRef, width: drawW } = useFittedWidth();
  // Looping packets run only while the diagram is on screen.
  const onScreen = useInView(boxRef);
  const animate = !reduce && onScreen;
  const m = sceneMetrics(drawW / VIEW_W);
  const nodeMax = m.node + 5;
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  const hit = (units: number) => Math.max(36, Math.round(units * 2 * (drawW / VIEW_W)));

  return (
    <div ref={boxRef} className="relative min-h-0 w-full flex-1" aria-live="polite">
      <div className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 flex-col items-center">
        <div
          className="relative shrink-0"
          style={{ width: drawW || 'min(100%, 760px)', aspectRatio: `${VIEW_W} / ${VIEW_H}` }}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute h-[75%] w-[64%] -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl"
            style={{
              left: pct(SCENE_CX, VIEW_W),
              top: pct(SCENE_CY, VIEW_H),
              background: `radial-gradient(circle, ${ENGINE_META[mind].soft}, transparent 68%)`,
            }}
          />
          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            className="absolute inset-0 h-full w-full"
            role="img"
            aria-label={`OneHook process, focused on ${active}`}
          >
            <defs>
              <marker
                id="process-arrow"
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M0 0 8 4 0 8Z" fill={BRAND.navy} fillOpacity="0.55" />
              </marker>
              <clipPath id="process-profile">
                <circle cx={CARD.x + CARD.w / 2} cy={CARD.y + 52} r="18" />
              </clipPath>
              {/* User-space units: a horizontal line has a zero-height bounding box, and a gradient in
                  bounding-box units would leave its stroke undrawn (only the arrowhead showed). */}
              <linearGradient
                id="process-line"
                gradientUnits="userSpaceOnUse"
                x1={MOMENT.x}
                y1={SCENE_CY}
                x2={SCENE_CX - RING}
                y2={SCENE_CY}
              >
                <stop offset="0" stopColor={ENGINE_META.engagement.color} />
                <stop offset="1" stopColor={ENGINE_META.meaning.color} />
              </linearGradient>
            </defs>

            <motion.g
              animate={{ opacity: sceneOpacity }}
              transition={{ duration: reduce ? 0 : 0.45 }}
            >
              {/* Faint orbits carry the six colours from the hero into the diagram. */}
              {[89, 112, 135].map((r, i) => (
                <ellipse
                  key={r}
                  cx={SCENE_CX}
                  cy={SCENE_CY}
                  rx={r * 1.38}
                  ry={r}
                  fill="none"
                  stroke={BRAND.navy}
                  strokeOpacity={i === 1 ? 0.16 : 0.075}
                  strokeDasharray={i === 1 ? '1 5' : undefined}
                />
              ))}

              {/* Input lane: A moment → Check → OneHook. Nothing else sits on this line. */}
              <path
                d={`M${MOMENT.x + m.moment + 2} ${SCENE_CY} H${SCENE_CX - RING - 6}`}
                fill="none"
                stroke="url(#process-line)"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeDasharray="3 6"
                markerEnd="url(#process-arrow)"
              />

              {/* A moment. */}
              <motion.g
                initial={false}
                animate={{ opacity: active === 'signal' ? 1 : 0.72 }}
                transition={{ duration: reduce ? 0 : 0.3 }}
              >
                <circle
                  cx={MOMENT.x}
                  cy={MOMENT.y}
                  r={m.moment}
                  fill="#FFFFFF"
                  stroke={ENGINE_META.engagement.deep}
                  strokeOpacity="0.5"
                />
                <circle
                  cx={MOMENT.x}
                  cy={MOMENT.y}
                  r={m.moment * 0.27}
                  fill={ENGINE_META.engagement.color}
                />
                <text
                  x={MOMENT.x}
                  y={MOMENT.y + m.moment + 6 + m.title * 0.72}
                  textAnchor="middle"
                  fill={BRAND.ink}
                  fontSize={m.title}
                  fontWeight="600"
                >
                  {active === 'signal'
                    ? (MOMENTS.find((m) => m.id === signal)?.label ?? 'A view')
                    : 'A moment'}
                </text>
                {m.showNotes && (
                  <text
                    x={MOMENT.x}
                    y={MOMENT.y + m.moment + 6 + m.title * 0.72 + 6 + m.note}
                    textAnchor="middle"
                    fill="rgba(10,11,16,0.48)"
                    fontSize={m.note}
                  >
                    profile activity
                  </text>
                )}
              </motion.g>

              {/* Checked on the way in. */}
              <motion.g
                initial={false}
                animate={{ opacity: active === 'journey' ? 1 : 0.72 }}
                transition={{ duration: reduce ? 0 : 0.3 }}
              >
                <circle
                  cx={CHECK.x}
                  cy={CHECK.y}
                  r={m.check}
                  fill="#FFFFFF"
                  stroke="rgba(10,11,16,0.24)"
                />
                <path
                  d={`M${CHECK.x - m.check * 0.4} ${CHECK.y} l${m.check * 0.25} ${m.check * 0.25} l${m.check * 0.55} -${m.check * 0.6}`}
                  fill="none"
                  stroke={BRAND.navy}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <text
                  x={CHECK.x}
                  y={CHECK.y - m.check - 8}
                  textAnchor="middle"
                  fill="rgba(10,11,16,0.55)"
                  fontSize={m.minor}
                  fontWeight="600"
                  style={uppercase}
                >
                  CHECK
                </text>
              </motion.g>

              {/* The fixed centre. Its label sits under the input lane, clear of every route. */}
              <circle
                cx={SCENE_CX}
                cy={SCENE_CY}
                r={RING}
                fill="#FFFFFF"
                stroke="rgba(10,11,16,0.09)"
              />
              <circle
                cx={SCENE_CX}
                cy={SCENE_CY}
                r={RING - 14}
                fill="#FFFFFF"
                stroke="rgba(10,11,16,0.18)"
              />
              {active !== 'mr-onehook' && (
                <image
                  href={BRAND.logo}
                  x={SCENE_CX - 34}
                  y={SCENE_CY - 34}
                  width="68"
                  height="68"
                />
              )}
              {/* What happens on the way in: OneHook sorts the moment for the minds that need it.
                  Centred on the lane between Check and the centre, the word above and its note below. */}
              <text
                x={SORT_X}
                y={SCENE_CY - 10 - m.minor * 0.3}
                textAnchor="middle"
                fill="rgba(10,11,16,0.5)"
                fontSize={m.minor}
                fontWeight="600"
                style={uppercase}
              >
                SORTED
              </text>
              {m.showNotes && (
                <text
                  x={SORT_X}
                  y={SCENE_CY + 12 + m.note * 0.8}
                  textAnchor="middle"
                  fill="rgba(10,11,16,0.45)"
                  fontSize={m.note}
                >
                  for the right minds
                </text>
              )}

              {/* Six minds stay spatially stable: three above the centre, three below. */}
              {ENGINE_ORDER.map((id) => {
                const p = MIND_POSITIONS[id];
                const selected =
                  (active === 'journey' && targets.includes(id)) ||
                  (active === 'minds' && mind === id) ||
                  (active === 'mr-onehook' && ROUTES.ask.includes(id));
                const above = LABEL_ABOVE.has(id);
                return (
                  <motion.g
                    key={id}
                    initial={false}
                    animate={{
                      opacity:
                        active === 'mr-onehook' && !selected
                          ? 0.72
                          : active === 'minds' && mind !== id
                            ? 0.69
                            : 1,
                    }}
                    transition={{ duration: reduce ? 0 : 0.3 }}
                  >
                    <motion.path
                      d={routePath(id, nodeMax + 3)}
                      fill="none"
                      stroke={ENGINE_META[id].deep}
                      strokeWidth={selected ? 1.8 : 1}
                      strokeDasharray={selected ? undefined : '2 7'}
                      markerEnd={selected ? 'url(#process-arrow)' : undefined}
                      initial={false}
                      animate={{ opacity: selected ? 0.95 : 0.25 }}
                    />
                    <motion.circle
                      cx={p.x}
                      cy={p.y}
                      r={m.node}
                      fill={selected ? ENGINE_META[id].soft : '#FFFFFF'}
                      stroke={selected ? ENGINE_META[id].deep : ENGINE_META[id].color}
                      initial={false}
                      animate={{ r: selected ? nodeMax : m.node }}
                      transition={
                        reduce ? { duration: 0 } : { type: 'spring', stiffness: 220, damping: 20 }
                      }
                    />
                    <motion.circle
                      cx={p.x}
                      cy={p.y}
                      r={m.node * 0.27}
                      fill={selected ? ENGINE_META[id].deep : ENGINE_META[id].color}
                      initial={false}
                      animate={{ r: (selected ? 0.36 : 0.27) * m.node }}
                    />
                    <text
                      x={p.x}
                      y={above ? p.y - nodeMax - 6 : p.y + nodeMax + 6 + m.label * 0.72}
                      textAnchor="middle"
                      fill={selected ? ENGINE_META[id].deep : '#414a5b'}
                      fontSize={m.label}
                      fontWeight="600"
                      style={uppercase}
                    >
                      {ENGINE_META[id].name.toUpperCase()}
                    </text>
                  </motion.g>
                );
              })}

              {/* The opt-in timeline is independent of inferred activity. */}
              <motion.g
                initial={false}
                animate={{ opacity: active === 'time' ? 1 : 0 }}
                transition={{ duration: reduce ? 0 : 0.35 }}
              >
                <path
                  d={`M${SCENE_CX + RING + 4} ${SCENE_CY} H${AXIS.x0 + AXIS.step * (AXIS.count - 1)}`}
                  stroke="rgba(10,11,16,0.12)"
                  strokeWidth="1"
                />
                {Array.from({ length: AXIS.count }, (_, i) => (
                  <motion.circle
                    key={i}
                    cx={AXIS.x0 + i * AXIS.step}
                    cy={SCENE_CY}
                    r={m.dot}
                    fill={i <= patternIndex * 2 + 2 ? ENGINE_META.rhythm.deep : '#D9DCE1'}
                    initial={false}
                    animate={{ r: i === patternIndex * 2 + 2 ? m.dot * 1.9 : m.dot }}
                  />
                ))}
                <text
                  x={AXIS.x0 - 7}
                  y={SCENE_CY - 14}
                  fill="rgba(10,11,16,0.42)"
                  fontSize={m.minor}
                  fontWeight="600"
                  style={uppercase}
                >
                  OPT IN
                </text>
                <text
                  x={AXIS.x0 + AXIS.step * (AXIS.count - 1) + 7}
                  y={SCENE_CY + m.dot * 1.9 + 6 + m.minor * 0.8}
                  textAnchor="end"
                  fill={ENGINE_META.rhythm.deep}
                  fontSize={m.minor}
                  fontWeight="600"
                  style={uppercase}
                >
                  LIKE BACK
                </text>
              </motion.g>

              {/* Mr OneHook turns a request into a visible, explained introduction. */}
              <motion.g
                initial={false}
                animate={{
                  opacity: active === 'mr-onehook' ? 1 : 0,
                  x: active === 'mr-onehook' ? 0 : 18,
                }}
                transition={{ duration: reduce ? 0 : 0.45, ease: EASE }}
              >
                <path
                  d={`M${SCENE_CX + RING + 4} ${SCENE_CY} H${CARD.x - 3}`}
                  fill="none"
                  stroke={ENGINE_META.wish.deep}
                  strokeWidth="2"
                  markerEnd="url(#process-arrow)"
                />
                <rect
                  x={CARD.x}
                  y={CARD.y}
                  width={CARD.w}
                  height={CARD.h}
                  rx="20"
                  fill="#FFFFFF"
                  stroke={ENGINE_META.wish.color}
                />
                <text
                  x={CARD.x + CARD.w / 2}
                  y={CARD.y + 14 + m.cardHead * 0.72}
                  textAnchor="middle"
                  fill={ENGINE_META.wish.deep}
                  fontSize={m.cardHead}
                  fontWeight="700"
                  style={uppercase}
                >
                  {suggestion ? 'IN PROFILE' : 'REQUEST'}
                </text>
                {suggestion ? (
                  <>
                    <image
                      href={suggestion.photo}
                      x={CARD.x + CARD.w / 2 - (suggestion === isha ? 42 : 38)}
                      y={CARD.y + (suggestion === isha ? 31 : 33)}
                      width={suggestion === isha ? 84 : 56}
                      height={suggestion === isha ? 84 : 56}
                      preserveAspectRatio="xMidYMid slice"
                      clipPath="url(#process-profile)"
                    />
                    <text
                      x={CARD.x + CARD.w / 2}
                      y={CARD.y + 78 + m.cardName * 0.72}
                      textAnchor="middle"
                      fill={BRAND.ink}
                      fontSize={m.cardName}
                      fontWeight="600"
                    >
                      {suggestion.name}
                    </text>
                  </>
                ) : (
                  <text
                    x={CARD.x + CARD.w / 2}
                    y={CARD.y + 78}
                    textAnchor="middle"
                    fontSize={m.cardName}
                    fill="#515865"
                  >
                    {person ? 'No detail' : 'Search for'}
                  </text>
                )}
                <text
                  x={CARD.x + CARD.w / 2}
                  y={CARD.y + CARD.h - 14}
                  textAnchor="middle"
                  fill={ENGINE_META.wish.deep}
                  fontSize={m.cardNote}
                  fontWeight="600"
                >
                  {selectedWish.label}
                </text>
              </motion.g>

              {/* Privacy is the boundary around everything, not another destination. */}
              <motion.g
                initial={false}
                animate={{ opacity: active === 'promises' ? 1 : 0 }}
                transition={{ duration: reduce ? 0 : 0.35 }}
              >
                <rect
                  x={BOUNDARY.x}
                  y={BOUNDARY.y}
                  width={BOUNDARY.w}
                  height={BOUNDARY.h}
                  rx={BOUNDARY.r}
                  fill="none"
                  stroke={BRAND.navy}
                  strokeOpacity="0.45"
                  strokeWidth="1.5"
                  strokeDasharray="4 8"
                />
                <rect
                  x={SCENE_CX - m.minor * 6}
                  y={BOUNDARY.y + BOUNDARY.h - m.minor * 0.8}
                  width={m.minor * 12}
                  height={m.minor * 1.6}
                  rx={m.minor * 0.8}
                  fill={BRAND.mist}
                />
                <text
                  x={SCENE_CX}
                  y={BOUNDARY.y + BOUNDARY.h + m.minor * 0.36}
                  textAnchor="middle"
                  fill={BRAND.navy}
                  fontSize={m.minor}
                  fontWeight="700"
                  style={uppercase}
                >
                  YOUR BOUNDARY
                </text>
              </motion.g>

              {/* A single packet makes the routing tangible. */}
              {animate && (active === 'signal' || active === 'journey') && (
                <motion.circle
                  key={`${signal}-${pulse}-${active}`}
                  r="5"
                  fill={ENGINE_META.engagement.deep}
                  stroke={ENGINE_META.engagement.color}
                  strokeOpacity="0.35"
                  strokeWidth="6"
                  initial={{ cx: MOMENT.x, cy: SCENE_CY, opacity: 0 }}
                  animate={{
                    cx: [MOMENT.x, CHECK.x, SCENE_CX],
                    cy: [SCENE_CY, SCENE_CY, SCENE_CY],
                    opacity: [0, 1, 0],
                  }}
                  transition={{
                    duration: 1.25,
                    repeat: Infinity,
                    repeatDelay: 0.6,
                    ease: 'easeInOut',
                  }}
                />
              )}
              {animate &&
                active === 'journey' &&
                targets.map((id) => {
                  const p = MIND_POSITIONS[id];
                  return (
                    <motion.circle
                      key={`${signal}-${pulse}-${id}`}
                      r="4"
                      fill={ENGINE_META[id].deep}
                      initial={{ cx: SCENE_CX, cy: SCENE_CY, opacity: 0 }}
                      animate={{ cx: p.x, cy: p.y, opacity: [0, 1, 0] }}
                      transition={{
                        duration: 0.9,
                        delay: 1.05,
                        repeat: Infinity,
                        repeatDelay: 0.95,
                        ease: 'easeInOut',
                      }}
                    />
                  );
                })}
            </motion.g>

            {erasing && (
              <motion.text
                x={SCENE_CX}
                y={SCENE_CY + RING + 8 + m.title * 0.72}
                textAnchor="middle"
                fill={BRAND.navy}
                fontSize={m.title}
                fontWeight="600"
                initial={{ opacity: 0 }}
                animate={{ opacity: reduce ? 1 : [0, 1, 1, 0] }}
                transition={{ duration: reduce ? 0 : 1.6 }}
              >
                Preview cleared
              </motion.text>
            )}
          </svg>

          {active === 'mr-onehook' && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute aspect-square -translate-x-1/2 -translate-y-1/2"
              style={{
                left: pct(SCENE_CX, VIEW_W),
                top: pct(SCENE_CY, VIEW_H),
                width: pct(84, VIEW_W),
              }}
            >
              <AlienScanner bare portrait className="size-full" />
            </div>
          )}
          {/* Transparent HTML controls make the drawn nodes directly operable by mouse, touch and
              keyboard. They are sized from the drawn scale so neighbouring targets never stack. */}
          <button
            type="button"
            aria-label="Go to A profile view"
            title="A moment"
            onClick={() => onJump('signal')}
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_chapter' })}
            className="absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent transition-colors hover:bg-[#A2525E]/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A2525E]/40"
            style={{
              left: pct(MOMENT.x, VIEW_W),
              top: pct(MOMENT.y, VIEW_H),
              width: hit(m.moment + 2),
              height: hit(m.moment + 2),
            }}
          />
          <button
            type="button"
            aria-label="Go to The signal"
            title="Follow the signal"
            onClick={() => onJump('journey')}
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_chapter' })}
            className="absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent transition-colors hover:bg-[#1F3A6B]/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F3A6B]/30"
            style={{
              left: pct(SCENE_CX, VIEW_W),
              top: pct(SCENE_CY, VIEW_H),
              width: hit(RING),
              height: hit(RING),
            }}
          />
          {ENGINE_ORDER.map((id) => {
            const p = MIND_POSITIONS[id];
            return (
              <button
                key={`control-${id}`}
                type="button"
                aria-label={`Explore ${ENGINE_META[id].name}`}
                title={`Explore ${ENGINE_META[id].name}`}
                onClick={() => onMind(id)}
                {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_tab' })}
                className="absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-transparent transition-colors hover:bg-black/[0.025] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/20"
                style={{
                  left: pct(p.x, VIEW_W),
                  top: pct(p.y, VIEW_H),
                  width: hit(nodeMax + 4),
                  height: hit(nodeMax + 4),
                }}
              />
            );
          })}
          {active === 'mr-onehook' && (
            <button
              type="button"
              aria-label="Explore the profile request"
              title="Explore the profile request"
              onClick={() => onJump('mr-onehook')}
              {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_chapter' })}
              className="absolute rounded-[16px] bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5B3F86]/30"
              style={{
                left: pct(CARD.x, VIEW_W),
                top: pct(CARD.y, VIEW_H),
                width: pct(CARD.w, VIEW_W),
                height: pct(CARD.h, VIEW_H),
              }}
            />
          )}
        </div>

        <div
          ref={captionRef}
          className="flex h-14 w-full max-w-md shrink-0 items-center justify-between gap-2"
        >
          <button
            type="button"
            className="science-step-button"
            aria-label={previous ? `Previous chapter, ${previous.title}` : 'Back to chapter list'}
            onClick={() => onJump(previous?.id ?? 'science-overview')}
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_chapter' })}
          >
            <ArrowUp className="size-4" aria-hidden="true" />
          </button>
          <p className="text-center text-xs font-medium leading-snug text-slate-600 sm:text-sm">
            {active === 'signal' && 'Choose a moment or tap a point'}
            {active === 'journey' && 'Follow the highlighted paths'}
            {active === 'minds' && MIND_COPY[mind].question}
            {active === 'time' && PATTERNS[patternIndex].title}
            {active === 'mr-onehook' &&
              (suggestion ? 'A clue from the sample profile' : 'Look for details in the profile')}
            {active === 'promises' &&
              (erasing ? 'Your existing chats stay in place' : 'You control your settings')}
          </p>
          <button
            type="button"
            className="science-step-button"
            aria-label={next ? `Next chapter, ${next.title}` : 'Continue to the research'}
            onClick={() => onJump(next?.id ?? 'research')}
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_chapter' })}
          >
            <ArrowDown className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

function FlatChoices<T extends string>({
  label,
  options,
  value,
  onChange,
  color = BRAND.navy,
  trackValue = 'science_tab',
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  color?: string;
  trackValue?: 'science_tab' | 'science_signal_kind';
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap gap-x-5 gap-y-1 border-b border-black/15"
    >
      {options.map((option) => {
        const on = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(option.id)}
            {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: trackValue })}
            className="relative min-h-11 pb-3 pt-2 text-left text-sm font-medium text-slate-600 transition-colors hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/20"
            style={{ color: on ? color : undefined }}
          >
            {option.label}
            <motion.span
              aria-hidden="true"
              className="absolute inset-x-0 -bottom-px h-0.5 origin-left"
              style={{ background: color }}
              animate={{ scaleX: on ? 1 : 0 }}
            />
          </button>
        );
      })}
    </div>
  );
}

function ProcessStep({
  chapter,
  title,
  body,
  active,
  children,
}: {
  chapter: ChapterDef;
  title: ReactNode;
  body: string;
  active: boolean;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  return (
    <section
      tabIndex={-1}
      id={chapter.id}
      data-chapter={chapter.id}
      aria-labelledby={`${chapter.id}-title`}
      className="relative flex min-h-[calc(88svh-var(--scene-h))] scroll-mt-[calc(69px+var(--scene-h))] items-start border-b border-black/10 px-1 pb-12 pt-9 last:border-none split:min-h-[76svh] split:scroll-mt-24 split:items-center split:py-20"
    >
      <motion.div
        className="w-full"
        initial={false}
        animate={{ opacity: active || reduce ? 1 : 0.82, y: active || reduce ? 0 : 6 }}
        transition={{ duration: reduce ? 0 : 0.45, ease: EASE }}
      >
        <div className="flex items-center gap-4">
          <span className="font-mono text-xs text-slate-600">{chapter.number}</span>
          <span className="h-px flex-1 bg-black/10" />
          <span className="science-label text-slate-600">{chapter.title}</span>
        </div>
        <h2
          id={`${chapter.id}-title`}
          className="mt-5 max-w-xl text-balance text-[2rem] font-light leading-[1.08] tracking-[-0.035em] sm:text-[clamp(2.25rem,3.5vw,3.5rem)]"
        >
          {title}
        </h2>
        <p className="mt-4 max-w-lg text-base leading-relaxed text-slate-600">{body}</p>
        <div className="mt-5 sm:mt-7">{children}</div>
      </motion.div>
    </section>
  );
}

export function ScienceProcess({
  person,
  chapters,
  onNavigate,
}: {
  person?: Candidate;
  chapters: readonly ChapterDef[];
  onNavigate: (id: string, focusTarget?: boolean) => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const steps = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<ProcessState>({
    active: 'signal',
    signal: 'view',
    mind: 'engagement',
    pattern: 'early',
    wish: 'music',
    pulse: 0,
    erasing: false,
  });

  const setActive = useCallback(
    (active: ScienceChapterId) => setState((s) => (s.active === active ? s : { ...s, active })),
    []
  );
  // Read the chapter in the visible text area. On phones the pinned diagram covers
  // the top of the viewport, so the midpoint of the whole screen is too high.
  useLayoutEffect(() => {
    const column: HTMLDivElement | null = steps.current;
    if (!column) return;
    const sections = column.querySelectorAll<HTMLElement>('[data-chapter]');
    if (!sections.length) return;
    let observer: IntersectionObserver;
    const measure = () => {
      observer?.disconnect();
      const top = parseFloat(getComputedStyle(sections[0]).scrollMarginTop);
      const line = Math.round(top + (window.innerHeight - top) * 0.4);
      observer = new IntersectionObserver(
        (entries) => {
          const current = entries.find((e) => e.isIntersecting);
          if (current) setActive(current.target.id as ScienceChapterId);
        },
        { rootMargin: `-${line}px 0px -${window.innerHeight - line - 1}px 0px` }
      );
      sections.forEach((el) => observer.observe(el));
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(column);
    window.addEventListener('resize', measure);
    return () => {
      resize.disconnect();
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [setActive]);

  const jump = useCallback(
    (active: ScienceChapterId | 'science-overview' | 'research') => {
      const leavingDiagram = active === 'science-overview' || active === 'research';
      if (!leavingDiagram) setActive(active);
      // Keep keyboard focus on the arrows while stepping between chapters.
      onNavigate(active, leavingDiagram);
    },
    [onNavigate, setActive]
  );
  const focusMind = useCallback(
    (mind: EngineId) => {
      setState((s) => ({ ...s, active: 'minds', mind }));
      onNavigate('minds', false);
    },
    [onNavigate]
  );
  const selectSignal = (signal: SignalKind) =>
    setState((s) => ({ ...s, signal, pulse: s.pulse + 1 }));
  const eraseTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (eraseTimer.current !== null) window.clearTimeout(eraseTimer.current);
    },
    []
  );
  const erase = () => {
    setState((s) => ({ ...s, erasing: true }));
    if (eraseTimer.current !== null) window.clearTimeout(eraseTimer.current);
    eraseTimer.current = window.setTimeout(() => setState((s) => ({ ...s, erasing: false })), 2000);
  };

  const activeMoment = MOMENTS.find((m) => m.id === state.signal) ?? MOMENTS[0];
  const activePattern = PATTERNS.find((p) => p.id === state.pattern) ?? PATTERNS[1];
  const activeWish = WISHES.find((w) => w.id === state.wish) ?? WISHES[0];
  const evidence = person && activeWish.evidence[person.name];
  const targetNames = useMemo(
    () => ROUTES[state.signal].map((id) => ENGINE_META[id].name).join(' · '),
    [state.signal]
  );

  return (
    // The process sits on the landing page's "How it works" ground, rising on the same curved edge,
    // so it reads as a new chapter after the white story index.
    <div className="relative" style={{ background: BRAND.mist }}>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-12 -translate-y-full sm:h-16 lg:h-20"
        style={{ background: BRAND.mist, clipPath: 'ellipse(100% 100% at 50% 100%)' }}
      />
      <div
        {...hideMrOneHook}
        style={SCENE_VARS}
        className="science-process relative mx-auto max-w-[1380px] overflow-x-clip px-4 sm:px-8 split:grid split:grid-cols-[minmax(0,1.25fr)_minmax(280px,0.75fr)] split:gap-12 lg:gap-24 lg:px-12"
      >
        <div className="science-pin sticky top-[69px] z-20 flex h-[var(--scene-h)] flex-col border-b border-black/[0.06] bg-[#EEF0F3] split:top-20 split:h-[calc(100svh-6rem)] split:border-b-0 split:bg-transparent split:py-4">
          <ProcessScene
            person={person}
            chapters={chapters}
            {...state}
            reduce={reduce}
            onJump={jump}
            onMind={focusMind}
          />
        </div>

        <div ref={steps} className="relative z-10">
          <ProcessStep
            chapter={chapters[0]}
            title={
              <>
                A detail makes you <em className="font-serif text-[#1F3A6B]">pause</em>
              </>
            }
            body={
              person
                ? 'Imagine Aarav opens this profile. What can OneHook learn from each step?'
                : 'What can OneHook learn when you open a profile, send a like or reply later?'
            }
            active={state.active === 'signal'}
          >
            {person && (
              <figure className="mb-5 flex items-center gap-4">
                <div className="science-avatar">
                  <img src={person.photo} alt="" data-portrait={person.name} />
                </div>
                <figcaption>
                  <p className="font-medium text-base">
                    {person.name}, {person.age}
                  </p>
                  <p className="text-sm leading-relaxed text-slate-600">“{person.bio}”</p>
                </figcaption>
              </figure>
            )}
            <FlatChoices
              label="Choose a moment"
              options={MOMENTS}
              value={activeMoment.id}
              onChange={selectSignal}
              color={ENGINE_META.engagement.deep}
              trackValue="science_signal_kind"
            />
            <div className="mt-6 flex items-start gap-3 text-sm leading-relaxed text-slate-600">
              <activeMoment.Icon
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: ENGINE_META.engagement.deep }}
                aria-hidden="true"
              />
              <p>{activeMoment.detail}</p>
            </div>
          </ProcessStep>

          <ProcessStep
            chapter={chapters[1]}
            title={
              <>
                Where does a <em className="font-serif text-[#1F3A6B]">like go?</em>
              </>
            }
            body="A like can shape what you see next. Try each action to see which parts of Discover use it."
            active={state.active === 'journey'}
          >
            <FlatChoices
              label="Choose a signal"
              options={SIGNAL_CHOICES}
              value={state.signal}
              onChange={selectSignal}
              color={ENGINE_META.rhythm.deep}
              trackValue="science_signal_kind"
            />
            <p className="mt-6 text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-600">
              Used by <span className="text-black/70">{targetNames}</span>
            </p>
          </ProcessStep>

          <ProcessStep
            chapter={chapters[2]}
            title={
              <>
                What shapes your <em className="font-serif text-[#1F3A6B]">suggestions?</em>
              </>
            }
            body="We call these six parts of Discover “minds”. Explore what each does. Distance, recent activity, popularity and paid boosts can also affect the order in Discover."
            active={state.active === 'minds'}
          >
            <FlatChoices
              label="Choose a mind"
              options={ENGINE_ORDER.map((id) => ({ id, label: ENGINE_META[id].name }))}
              value={state.mind}
              onChange={(mind) => setState((s) => ({ ...s, mind }))}
              color={ENGINE_META[state.mind].deep}
            />
            <p className="mt-5 text-lg font-medium">{MIND_COPY[state.mind].question}</p>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-600">
              {MIND_COPY[state.mind].answer}
            </p>
          </ProcessStep>

          <ProcessStep
            chapter={chapters[3]}
            title={
              <>
                You decide when you’re <em className="font-serif text-[#1F3A6B]">ready</em>
              </>
            }
            body="Only you can opt in. For up to 72 hours, Discover looks for people who are ready too and puts them first among the eligible profiles it finds. Best fit starts with people who already liked you."
            active={state.active === 'time'}
          >
            <FlatChoices
              label="Move through time"
              options={PATTERNS}
              value={state.pattern}
              onChange={(pattern) => setState((s) => ({ ...s, pattern }))}
              color={ENGINE_META.rhythm.deep}
            />
            <div className="mt-6 flex items-start gap-3">
              <Clock3
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: ENGINE_META.rhythm.deep }}
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-semibold text-black/70">{activePattern.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">{activePattern.body}</p>
              </div>
            </div>
            <ResearchNote topic="Readiness" />
          </ProcessStep>

          <ProcessStep
            chapter={chapters[4]}
            title={
              <>
                Ask in <em className="font-serif text-[#1F3A6B]">your own words</em>
              </>
            }
            body={
              person
                ? 'Mr.OneHook is your AI guide in Discover. Try a request and compare it with ' +
                  person.name +
                  '’s profile. What did she actually share?'
                : 'Mr.OneHook is your AI guide in Discover. Try a request to see what he can look for in a profile.'
            }
            active={state.active === 'mr-onehook'}
          >
            <FlatChoices
              label="Ask Mr OneHook"
              options={WISHES}
              value={state.wish}
              onChange={(wish) => setState((s) => ({ ...s, wish }))}
              color={ENGINE_META.wish.deep}
            />
            <div className="mt-6 flex items-start gap-3">
              <Sparkles
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: ENGINE_META.wish.deep }}
                aria-hidden="true"
              />
              <div>
                <p className="text-sm font-light leading-relaxed text-black/65">
                  “{activeWish.ask}”
                </p>
                <p
                  className="mt-2 text-xs font-semibold uppercase tracking-[0.18em]"
                  style={{ color: ENGINE_META.wish.deep }}
                >
                  {person
                    ? evidence
                      ? 'In her profile'
                      : 'No detail in her profile'
                    : 'What to look for'}
                </p>
                <p className="mt-1 text-sm leading-relaxed text-slate-600">
                  {person
                    ? (evidence ??
                      (person === isha
                        ? 'Isha mentions long walks. You’d have to ask her about hiking.'
                        : 'Tara’s profile says nothing about gigs. You’d have to ask her.'))
                    : 'A mention of ' +
                      activeWish.label.toLowerCase() +
                      ' in someone’s profile or interests.'}
                </p>
              </div>
            </div>
          </ProcessStep>

          <ProcessStep
            chapter={chapters[5]}
            title={
              <>
                What stays <em className="font-serif text-[#1F3A6B]">private?</em>
              </>
            }
            body="You choose when to leave Best fit. Your existing chats and ordinary likes stay in place."
            active={state.active === 'promises'}
          >
            <ul className="divide-y divide-black/[0.07] border-y border-black/[0.08]">
              {PROMISES.map(([title, body]) => (
                <li key={title} className="flex gap-4 py-4">
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#1F3A6B]"
                    aria-hidden="true"
                  />
                  <div>
                    <p className="text-sm font-semibold text-black/75">{title}</p>
                    <p className="mt-1 text-sm leading-relaxed text-slate-600">{body}</p>
                  </div>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={erase}
              {...trackProps(UiElement.LANDING_DEMO_INTERACT, { value: 'science_erasure' })}
              className="mt-7 inline-flex min-h-11 items-center gap-3 border-b border-[#1F3A6B] pb-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-[#1F3A6B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F3A6B]/30"
            >
              <Activity className="h-4 w-4" aria-hidden="true" /> Preview leaving Best fit
            </button>
          </ProcessStep>
        </div>
      </div>
    </div>
  );
}
