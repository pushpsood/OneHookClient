import { useId } from 'react';

export interface RoseIconProps {
  spent?: boolean;
  size?: number;
  className?: string;
}

const S = 44;

/** The line art, computed once (it does not depend on props). */
const ROSE_PATH = (() => {
  const cx = S / 2;
  const cy = S / 2 - S * 0.06;
  const maxR = S * 0.24;
  const f = (n: number) => n.toFixed(2);
  let d = '';
  const turns = 2.5;
  const steps = 72;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = t * turns * 2 * Math.PI;
    const r = maxR * t;
    d += `${i === 0 ? 'M' : 'L'}${f(cx + r * Math.cos(a))} ${f(cy + r * Math.sin(a))} `;
  }
  const petalR = maxR * 1.05;
  d += `M${f(cx - petalR)} ${f(cy)} `;
  d += `C${f(cx - petalR)} ${f(cy - petalR * 0.7)} ${f(cx - petalR * 0.6)} ${f(cy - petalR)} ${f(cx)} ${f(cy - petalR)} `;
  d += `C${f(cx + petalR * 0.6)} ${f(cy - petalR)} ${f(cx + petalR)} ${f(cy - petalR * 0.7)} ${f(cx + petalR)} ${f(cy)} `;
  const stemTop = cy + maxR * 0.9;
  const stemBottom = S - S * 0.1;
  d += `M${f(cx)} ${f(stemTop)} L${f(cx)} ${f(stemBottom)} `;
  const leafY = (stemTop + stemBottom) / 2;
  d += `M${f(cx)} ${f(leafY)} Q${f(cx - S * 0.1)} ${f(leafY - S * 0.1)} ${f(cx - S * 0.16)} ${f(leafY - S * 0.02)} `;
  d += `M${f(cx)} ${f(leafY + S * 0.04)} Q${f(cx + S * 0.1)} ${f(leafY - S * 0.04)} ${f(cx + S * 0.16)} ${f(leafY + S * 0.02)} `;
  return d.trim();
})();

/**
 * RoseIcon — the canonical discovery rose (super-like) glyph, matched to iOS `RoseButton`:
 * a stroked line-art rose (2.5-turn spiral bloom, outer petal arcs, stem + two leaves) over a
 * 4-stop rose-gold metallic disc, desaturating to silver in the "spent" (no roses left) state.
 */
export function RoseIcon({ spent = false, size, className = 'w-10 h-10 shrink-0' }: RoseIconProps) {
  const uid = useId().replace(/:/g, '');
  const gid = `${spent ? 'ohRoseMetalSpent' : 'ohRoseMetal'}-${uid}`;
  const stops = spent
    ? ['#dbdbdb', '#b3b3b3', '#8c8c8c', '#c7c7c7']
    : ['#fce0d4', '#e8a899', '#c98080', '#f5cfc2'];
  const stroke = spent ? '#737373' : 'rgba(92,15,33,0.92)';
  return (
    <svg
      viewBox={`0 0 ${S} ${S}`}
      {...(size != null ? { width: size, height: size } : {})}
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={stops[0]} />
          <stop offset="0.42" stopColor={stops[1]} />
          <stop offset="0.76" stopColor={stops[2]} />
          <stop offset="1" stopColor={stops[3]} />
        </linearGradient>
      </defs>
      <circle cx={S / 2} cy={S / 2} r={S / 2 - 1} fill={`url(#${gid})`} />
      {/* A fixed on-screen line width (like iOS's 1-pt floor), so the line art stays visible at badge size (12 px). */}
      <path
        d={ROSE_PATH}
        fill="none"
        stroke={stroke}
        strokeWidth={1.25}
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
