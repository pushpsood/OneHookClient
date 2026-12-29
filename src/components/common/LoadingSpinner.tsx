import { brand } from '../../lib/brand';
import { useTheme, type ResolvedTheme } from '../../lib/theme';

interface LoadingSpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  fullScreen?: boolean;
  /** Override the app surface for fixed backgrounds and inverted action buttons. */
  surface?: ResolvedTheme | 'inverse';
}

/** Pixel dimensions for each named size. The full-screen loader uses a larger fixed size. */
const SIZE_PX = {
  sm: 20,
  md: 40,
  lg: 56,
} as const;

const FULLSCREEN_PX = 124;

/** Only the heart rotates. Full-screen loading matches the original boot splash. */
export function LoadingSpinner({ size = 'md', fullScreen = false, surface }: LoadingSpinnerProps) {
  const { resolvedTheme, isDark } = useTheme();
  const background = surface === 'inverse' ? (isDark ? 'light' : 'dark') : surface;
  const art = brand[fullScreen ? resolvedTheme : background ?? resolvedTheme];
  const px = fullScreen ? FULLSCREEN_PX : SIZE_PX[size];
  const loader = (
    <div
      className="relative"
      style={{ width: px, height: px, perspective: px * 5 }}
      role="status"
      aria-label="Loading"
    >
      <img
        src={fullScreen ? art.heart : art.compactHeart}
        alt=""
        className="absolute inset-0 w-full h-full object-contain animate-oh-flip motion-reduce:animate-none origin-center"
      />
      <img
        src={fullScreen ? art.one : art.compactOne}
        alt=""
        className="absolute inset-0 w-full h-full object-contain z-10"
      />
    </div>
  );

  if (!fullScreen) return loader;
  return (
    <div className={`min-h-dvh flex items-center justify-center ${isDark ? 'bg-[#121212]' : 'bg-bg'}`}>
      {loader}
    </div>
  );
}
