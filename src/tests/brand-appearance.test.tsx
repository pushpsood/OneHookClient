// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TopBar } from '../app/TopBar';
import { BrandWordmark } from '../components/common/BrandWordmark';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { brand } from '../lib/brand';
import { setAppTheme } from '../lib/theme';

afterEach(() => {
  cleanup();
  setAppTheme('system');
  document.head.querySelectorAll('link[data-brand-icon]').forEach((link) => link.remove());
});

it('switches the chat vector with the theme while public wordmarks stay on white', () => {
  render(<TopBar activeTab="MATCHES" onNavigateToDiscovery={() => {}} />);
  const chat = screen.getByRole('button', { name: 'OneHook Home' }).querySelector('img');
  const onWhite = render(<BrandWordmark />).container.querySelector('img');
  for (const mode of ['dark', 'light'] as const) {
    act(() => setAppTheme(mode));
    expect(chat?.getAttribute('src')).toBe(brand[mode].compact);
    expect(onWhite?.getAttribute('src')).toBe(brand.light.compact);
  }
});

it('keeps both compact paths solid and readable on their header surface', () => {
  function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map((start) => {
      const value = parseInt(hex.slice(start, start + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const mode of ['dark', 'light'] as const) {
    const svg = readFileSync('public' + brand[mode].compact, 'utf8');
    const mark = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const paths = mark.querySelectorAll('path');
    expect(paths).toHaveLength(2);
    expect(mark.querySelector('image, filter, [stroke], [opacity]')).toBeNull();
    const bg = luminance(mode === 'dark' ? '#000000' : '#ffffff');
    for (const path of paths) {
      const ink = luminance(path.getAttribute('fill')!);
      expect((Math.max(ink, bg) + 0.05) / (Math.min(ink, bg) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

it('keeps the original splash layers and browser icon in sync with the theme', () => {
  for (const appearance of ['light', 'dark']) {
    const link = document.createElement('link');
    link.dataset.brandIcon = appearance;
    document.head.appendChild(link);
  }
  const splash = readFileSync('index.html', 'utf8');
  render(<LoadingSpinner fullScreen />);
  const [heart, one] = screen.getByRole('status').querySelectorAll('img');
  for (const mode of ['dark', 'light'] as const) {
    act(() => setAppTheme(mode));
    expect(splash).toContain(brand[mode].heart);
    expect(splash).toContain(brand[mode].one);
    expect(heart.getAttribute('src')).toBe(brand[mode].heart);
    expect(one.getAttribute('src')).toBe(brand[mode].one);
    expect(heart.classList.contains('animate-oh-flip')).toBe(true);
    expect(one.classList.contains('animate-oh-flip')).toBe(false);
    expect(document.querySelectorAll('link[media="all"]')).toHaveLength(1);
    expect(document.querySelector<HTMLLinkElement>('link[media="all"]')?.dataset.brandIcon).toBe(mode);
  }
});
