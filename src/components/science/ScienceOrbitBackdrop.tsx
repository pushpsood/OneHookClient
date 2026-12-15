import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AURORA } from './ScienceUi';
import { ORBITS } from './ScienceDiagrams';
import { fitScienceDisc, ScienceDisc, useScienceDiscMotion } from './ScienceHero';

/** Use the science hero's disc directly. Only the space available to it differs here. */
export function ScienceOrbitBackdrop({
  focused,
  children,
}: {
  focused: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { disc, onPointerMove, onPointerLeave } = useScienceDiscMotion(root);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      // Keep fractional pixels so the disc centre lines up with the CSS arm positions.
      const { width, height } = el.getBoundingClientRect();
      setSize((prev) => (prev.w === width && prev.h === height ? prev : { w: width, h: height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const cx = size.w / 2;
  const cy = size.h / 2;
  const { tilt, orbitScale } = fitScienceDisc(size.w, size.h);
  // The closest point of the innermost ellipse is on its short axis. Reserve
  // the dots' radius and an air gap there, including on tall, narrow phones.
  const logoR = Math.min(88, (ORBITS[0].radius - 14) * orbitScale * tilt);

  return (
    <div
      ref={root}
      className="oh-galaxy absolute inset-0"
      data-focused={focused}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      <div
        aria-hidden="true"
        className="oh-aurora absolute inset-0"
        style={{ background: AURORA }}
      />
      <ScienceDisc
        layout={{ cx, cy, tilt, orbitScale, logoR }}
        {...disc}
        shade="#000"
      >
        {children}
      </ScienceDisc>
    </div>
  );
}
