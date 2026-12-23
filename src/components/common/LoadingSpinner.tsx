import { brand } from '../../lib/brand';
import { useTheme } from '../../lib/theme';

interface LoadingSpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  fullScreen?: boolean;
}

/** Pixel dimensions for each named size. The full-screen loader uses a larger fixed size. */
const SIZE_PX = {
  sm: 20,
  md: 40,
  lg: 56,
} as const;

const FULLSCREEN_PX = 124;

/**
 * The OneHook brand loader: the silver heart flips around the Y axis in 3D while the navy "1" stays
 * fixed on top (matches the iOS HeartLoaderView and the index.html boot splash). This is the single
 * loader used everywhere in the app — inline, per-view (menu switches), and full screen — so the
 * loading experience is identical in every surface.
 */
export function LoadingSpinner({ size = 'md', fullScreen = false }: LoadingSpinnerProps) {
  const { resolvedTheme, isDark } = useTheme();
  const px = fullScreen ? FULLSCREEN_PX : SIZE_PX[size];
  const loader = (
    <div
      className="relative"
      style={{ width: px, height: px, perspective: px * 5 }}
      role="status"
      aria-label="Loading"
    >
      <img
        src={brand[resolvedTheme].heart}
        alt=""
        className="absolute inset-0 w-full h-full object-contain animate-oh-flip motion-reduce:animate-none origin-center"
      />
      <img
        src={brand[resolvedTheme].one}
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
