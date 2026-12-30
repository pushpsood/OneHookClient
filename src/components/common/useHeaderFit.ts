import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Measure the fully expanded brand against the controls that must stay in the row.
 * Keep both measurements independent of the compact state so restoring the name
 * never depends on the space left by an optional close button or expanded menu.
 */
export function useHeaderFit() {
  const rowRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);
  const middleRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(true);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const brand = brandRef.current;
    const actions = actionsRef.current;
    if (!row || !brand || !actions) return;
    const middle = middleRef.current;
    const check = () => {
      const css = getComputedStyle(row);
      const available =
        row.getBoundingClientRect().width -
        (parseFloat(css.paddingLeft) || 0) -
        (parseFloat(css.paddingRight) || 0);
      const center = middle?.getBoundingClientRect().width ?? 0;
      const gaps = (parseFloat(css.columnGap) || 0) * (center ? 2 : 1);
      const required =
        brand.getBoundingClientRect().width + center + actions.getBoundingClientRect().width + gaps;
      setCompact(required > available);
    };
    check();
    const observer = new ResizeObserver(check);
    for (const el of [row, brand, middle, actions]) if (el) observer.observe(el);
    window.addEventListener('resize', check);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', check);
    };
  }, []);

  return { rowRef, brandRef, middleRef, actionsRef, compact };
}
