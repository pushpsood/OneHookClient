import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RoseIcon } from '../components/ui/RoseIcon';

describe('RoseIcon', () => {
  it('gives every instance on a page its own gradient id', () => {
    const html = renderToStaticMarkup(
      <div>
        <RoseIcon />
        <RoseIcon />
        <RoseIcon spent />
      </div>,
    );
    const ids = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(html).toContain(`url(#${id})`);
  });

  it('is decorative and keeps its line art visible at badge size', () => {
    const html = renderToStaticMarkup(<RoseIcon className="w-3 h-3" />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('vector-effect="non-scaling-stroke"');
  });

  it('turns silver when no roses are left', () => {
    expect(renderToStaticMarkup(<RoseIcon spent />)).toContain('#737373');
    expect(renderToStaticMarkup(<RoseIcon />)).not.toContain('#737373');
  });
});
