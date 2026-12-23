// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { BrandWordmark } from '../components/common/BrandWordmark';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { brand } from '../lib/brand';
import { setAppTheme } from '../lib/theme';

afterEach(() => {
  cleanup();
  setAppTheme('system');
  document.head.querySelectorAll('link[data-brand-icon]').forEach((link) => link.remove());
});

it('changes the wordmark, stationary numeral, rotating heart and browser icon together', () => {
  for (const appearance of ['light', 'dark']) {
    const link = document.createElement('link');
    link.dataset.brandIcon = appearance;
    document.head.appendChild(link);
  }
  const { container } = render(<><BrandWordmark /><LoadingSpinner fullScreen /></>);
  const [heart, one] = screen.getByRole('status').querySelectorAll('img');
  for (const mode of ['dark', 'light'] as const) {
    act(() => setAppTheme(mode));
    expect(container.querySelector('img')?.getAttribute('src')).toBe(brand[mode].mark);
    expect(heart.getAttribute('src')).toBe(brand[mode].heart);
    expect(one.getAttribute('src')).toBe(brand[mode].one);
    expect(heart.classList.contains('animate-oh-flip')).toBe(true);
    expect(one.classList.contains('animate-oh-flip')).toBe(false);
    expect(document.querySelectorAll('link[media="all"]')).toHaveLength(1);
    expect(document.querySelector<HTMLLinkElement>('link[media="all"]')?.dataset.brandIcon).toBe(mode);
  }
});
