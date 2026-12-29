import { brand } from '../../lib/brand';
import type { ResolvedTheme } from '../../lib/theme';

interface BrandWordmarkProps {
  /** Public headers and footers stay white even when the signed-in app is dark. */
  appearance?: ResolvedTheme;
  text?: string;
  className?: string;
  textClassName?: string;
  imageClassName?: string;
}

export function BrandWordmark({
  appearance = 'light',
  text = 'ONEHOOK.',
  className = '',
  textClassName = '',
  imageClassName = '',
}: BrandWordmarkProps) {
  return (
    <div className={`inline-flex items-center gap-2 align-middle ${className}`.trim()}>
      <img
        src={brand[appearance].compact}
        alt=""
        aria-hidden="true"
        className={`w-auto shrink-0 object-contain ${imageClassName || 'h-[1em]'}`.trim()}
      />
      <span className={textClassName}>{text}</span>
    </div>
  );
}

