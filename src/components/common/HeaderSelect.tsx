import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { ICON_SECTION } from '../../lib/icon-tokens';

/** Keep the platform picker and keyboard behavior. The visible label can shrink to an icon
 * without shrinking the native select below the font size that avoids zoom on iOS. */
export function HeaderSelect({
  label,
  display,
  value,
  onChange,
  children,
  className = '',
}: {
  label: string;
  display: ReactNode;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label
      className={`relative inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg focus-within:outline-2 focus-within:outline-accent hover:text-text ${className}`}
    >
      <span aria-hidden="true" className="flex items-center gap-1.5 whitespace-nowrap">
        {display}
      </span>
      <ChevronDown aria-hidden="true" className={ICON_SECTION.header.caret} />
      <select
        aria-label={label}
        title={label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      >
        {children}
      </select>
    </label>
  );
}
