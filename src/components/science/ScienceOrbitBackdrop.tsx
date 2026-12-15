import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useInView, useMotionValue, useReducedMotion } from 'motion/react';
import { AURORA } from './ScienceUi';
import { CX, CY, ORBITS } from './ScienceDiagrams';
import { fitScienceDisc, ScienceDisc, type Pulse } from './ScienceHero';

/** Use the science hero's disc directly. Only the space available to it differs here. */
export function ScienceOrbitBackdrop({
  focused,
  children,
}: {
  focused: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const still = useMotionValue(0);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const cx = size.w / 2;
  const cy = size.h / 2;
  const { tilt, orbitScale } = fitScienceDisc(Math.max(1, cx - (size.w < 640 ? 12 : 32)), cy);
  // The closest point of the innermost ellipse is on its short axis. Reserve
  // the dots' radius and an air gap there, including on tall, narrow phones.
  const logoR = Math.min(88, (ORBITS[0].radius - 14) * orbitScale * tilt);

  const inView = useInView(root);
  const reduce = useReducedMotion();
  const active = focused && inView && !reduce;
  const [pulses, setPulses] = useState<Pulse[]>([]);
  const nextId = useRef(0);
  const onArrive = useCallback((pulse: Pulse) => {
    setPulses((prev) => prev.filter((p) => p.id !== pulse.id));
  }, []);

  // The Explore button still wakes the disc on hover or keyboard focus.
  useEffect(() => {
    if (!active) return;
    const send = () => {
      if (document.visibilityState !== 'visible') return;
      const orbit = ORBITS[Math.floor(Math.random() * ORBITS.length)];
      const angle = Math.random() * Math.PI * 2;
      const pulse = {
        id: nextId.current++,
        x: CX + Math.cos(angle) * orbit.radius,
        y: CY + Math.sin(angle) * orbit.radius,
        engine: orbit.engine,
      };
      setPulses((prev) => [...prev.slice(-2), pulse]);
    };
    send();
    const timer = window.setInterval(send, 1100);
    return () => window.clearInterval(timer);
  }, [active]);

  return (
    <div ref={root} className="oh-galaxy absolute inset-0" data-focused={focused}>
      <div
        aria-hidden="true"
        className="oh-aurora absolute inset-0"
        style={{ background: AURORA }}
      />
      <ScienceDisc
        layout={{ cx, cy, tilt, orbitScale, logoR }}
        sx={still}
        sy={still}
        spin={active}
        reduce={!!reduce}
        pulses={pulses}
        onArrive={onArrive}
        shade="#000"
      >
        {children}
      </ScienceDisc>
    </div>
  );
}
