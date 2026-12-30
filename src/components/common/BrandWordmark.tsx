import { brand } from '../../lib/brand';
import type { ResolvedTheme } from '../../lib/theme';

interface BrandWordmarkProps {
  /** Public headers and footers stay white even when the signed-in app is dark. */
  appearance?: ResolvedTheme;
  text?: string;
  className?: string;
  textClassName?: string;
}

export function BrandWordmark({
  appearance = 'light',
  text = 'ONEHOOK.',
  className = '',
  textClassName = '',
}: BrandWordmarkProps) {
  return (
    <div className={`inline-flex items-center gap-2 align-middle ${className}`.trim()}>
      <img
        src={brand[appearance].compact}
        alt=""
        aria-hidden="true"
        className="h-[1em] w-auto shrink-0 object-contain"
      />
      <span className={textClassName}>{text}</span>
    </div>
  );
}

/** Keep the heart at the wordmark's type size even when the name is hidden. */
export function PublicHeaderWordmark({ textClassName }: { textClassName?: string }) {
  return (
    <BrandWordmark
      className="shrink-0 text-xl sm:text-2xl font-bold tracking-tighter uppercase whitespace-nowrap"
      textClassName={textClassName}
    />
  );
}

