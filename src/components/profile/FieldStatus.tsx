import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ModerationBadge, type ModerationBadgeProps } from '../ui/ModerationBadge';

/** Fit the verdict in the space left by the field name, including in split preview. */
export function FieldStatus({ status, rejectionLabel }: ModerationBadgeProps) {
  const slot = useRef<HTMLSpanElement>(null);
  const badge = useRef<HTMLSpanElement>(null);
  const id = useId();
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const row = slot.current;
    const label = badge.current;
    if (!row || !label || typeof ResizeObserver === 'undefined') return;
    // Keep the full badge measurable even when it doubles as the compact tooltip.
    const measure = () => setCompact(label.getBoundingClientRect().width > row.getBoundingClientRect().width);
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(label);
    measure();
    return () => observer.disconnect();
  }, [status]);

  useEffect(() => {
    if (!compact || !status) {
      setOpen(false);
      return;
    }
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!slot.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [compact, open, status]);

  if (!status) return null;
  return (
    <span ref={slot} className="relative flex min-h-7 min-w-7 flex-1 items-center justify-end">
      <span ref={badge} id={id} role={compact ? 'tooltip' : undefined} aria-hidden={compact && !open}
        className={`absolute right-0 flex w-max whitespace-nowrap ${compact ? 'bottom-full z-20' : ''} ${compact && !open ? 'invisible' : ''}`}>
        <ModerationBadge status={status} rejectionLabel={rejectionLabel} showLabel />
      </span>
      {compact && (
        <button type="button" aria-labelledby={id} aria-expanded={open}
          data-track-exempt="disabled: local profile review status disclosure"
          className="profile-status-toggle grid size-7 place-items-center rounded-full cursor-help focus-visible:outline-2"
          onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
          onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}>
          <ModerationBadge status={status} className="pointer-events-none" size="md" />
        </button>
      )}
    </span>
  );
}
