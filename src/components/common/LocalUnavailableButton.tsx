import React, { useId, useState } from 'react';
import { Info } from 'lucide-react';
import { LOCAL_UNAVAILABLE_COPY, type LocalUnavailableFeature } from '../../lib/local-dev';

interface LocalUnavailableButtonProps {
  feature: LocalUnavailableFeature;
  /** The button's normal icon + label, shown dimmed. */
  children: React.ReactNode;
  /** The normal button's classes, so the placeholder keeps the same size and shape. */
  className: string;
}

/**
 * Stand-in for a button whose feature cannot work on localhost (see lib/local-dev.ts). It looks
 * disabled and says "Not available locally"; hovering, focusing or tapping it explains why and how to
 * test the feature in the gamma apps.
 *
 * It uses `aria-disabled` rather than `disabled`, because a disabled button receives no hover, focus
 * or tap, so testers could never open the explanation.
 */
export function LocalUnavailableButton({ feature, children, className }: LocalUnavailableButtonProps) {
  const copy = LOCAL_UNAVAILABLE_COPY[feature];
  const tooltipId = useId();
  const [open, setOpen] = useState(false);

  return (
    <span className="group relative block w-full">
      <button
        type="button"
        aria-disabled="true"
        aria-describedby={tooltipId}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onBlur={() => setOpen(false)}
        data-track-exempt="disabled: unavailable on localhost; the press only opens its explanation"
        className={`${className} opacity-50 cursor-not-allowed`}
      >
        {children}
        <span className="ml-1 inline-flex items-center gap-1 normal-case tracking-normal text-[10px] font-semibold opacity-80">
          <Info className="w-3 h-3" aria-hidden="true" /> Not available locally
        </span>
      </button>
      <span
        role="tooltip"
        id={tooltipId}
        className={`absolute bottom-full left-0 right-0 z-20 mb-2 rounded border border-border bg-surface p-3 text-left text-xs normal-case tracking-normal text-text shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 ${
          open ? 'visible opacity-100' : 'invisible opacity-0'
        }`}
      >
        <span className="block font-semibold">Not available on localhost</span>
        <span className="mt-1 block opacity-80">{copy.why}</span>
        <span className="mt-2 block font-semibold">How to test it</span>
        {copy.howToTest.map(({ platform, steps }) => (
          <span key={platform} className="mt-1 block opacity-80">
            <span className="font-semibold">{platform}:</span> {steps}
          </span>
        ))}
      </span>
    </span>
  );
}
