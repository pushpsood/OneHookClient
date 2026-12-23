import { brand } from '../../lib/brand';
import { useTheme } from '../../lib/theme';

interface BrandWordmarkProps {
  text?: string;
  className?: string;
  textClassName?: string;
  imageClassName?: string;
}

export function BrandWordmark({
  text = 'ONEHOOK.',
  className = '',
  textClassName = '',
  imageClassName = '',
}: BrandWordmarkProps) {
  const { resolvedTheme } = useTheme();
  return (
    <div className={`inline-flex items-center gap-2 align-middle ${className}`.trim()}>
      <img
        src={brand[resolvedTheme].mark}
        alt=""
        aria-hidden="true"
        className={`w-auto shrink-0 object-contain ${imageClassName || 'h-[1em]'}`.trim()}
      />
      <span className={textClassName}>{text}</span>
    </div>
  );
}

