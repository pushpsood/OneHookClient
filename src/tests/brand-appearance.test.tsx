// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TopBar } from '../app/TopBar';
import { BrandWordmark, PublicHeaderWordmark } from '../components/common/BrandWordmark';
import { LoadingSpinner } from '../components/common/LoadingSpinner';
import { brand } from '../lib/brand';
import { setAppTheme } from '../lib/theme';

afterEach(() => {
  cleanup();
  setAppTheme('system');
  document.head.querySelectorAll('link[data-brand-icon]').forEach((link) => link.remove());
});

it('sizes the public heart with the wordmark even when the name is hidden', () => {
  const { container, rerender } = render(<PublicHeaderWordmark />);
  for (const textClassName of ['', 'sr-only']) {
    rerender(<PublicHeaderWordmark textClassName={textClassName} />);
    const heart = container.querySelector('img')!;
    expect(heart.classList.contains('h-[1em]')).toBe(true);
    expect(heart.parentElement?.classList.contains('text-xl')).toBe(true);
    expect(heart.parentElement?.classList.contains('sm:text-2xl')).toBe(true);
    expect(screen.getByText('ONEHOOK.').className).toBe(textClassName);
  }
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

function expectLegiblePaths(mark: Document, background: string) {
  function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map((start) => {
      const value = parseInt(hex.slice(start, start + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const paths = mark.querySelectorAll('path');
  expect(paths).toHaveLength(2);
  const bg = luminance(background);
  for (const path of paths) {
    const ink = luminance(path.getAttribute('fill')!);
    expect((Math.max(ink, bg) + 0.05) / (Math.min(ink, bg) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
}

it('keeps both compact paths solid and readable on their header surface', () => {
  for (const mode of ['dark', 'light'] as const) {
    const svg = readFileSync('public' + brand[mode].compact, 'utf8');
    const mark = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(mark.querySelector('image, filter, [stroke], [opacity]')).toBeNull();
    expectLegiblePaths(mark, mode === 'dark' ? '#000000' : '#ffffff');
  }
});

it('keeps inline spinners readable on the actual surface in either appearance', () => {
  render(
    <>
      <LoadingSpinner size="sm" />
      <LoadingSpinner surface="inverse" />
      <LoadingSpinner surface="light" />
    </>
  );
  for (const mode of ['dark', 'light'] as const) {
    act(() => setAppTheme(mode));
    const expected = [brand[mode], mode === 'dark' ? brand.light : brand.dark, brand.light];
    screen.getAllByRole('status').forEach((spinner, index) => {
      const [ring, digit] = spinner.querySelectorAll('img');
      const art = expected[index];
      expect(ring.getAttribute('src')).toBe(art.compactHeart);
      expect(digit.getAttribute('src')).toBe(art.compactOne);
      expect(ring.classList.contains('animate-oh-flip')).toBe(true);
      expect(digit.classList.contains('animate-oh-flip')).toBe(false);
      const mark = readFileSync('public' + art.compact, 'utf8');
      for (const layer of [art.compactHeart, art.compactOne]) {
        const svg = readFileSync('public' + layer, 'utf8');
        expect(mark).toContain(svg.match(/<path [^>]+>/)![0]);
      }
    });
  }
});

it('moves both layers together only in round upload controls', () => {
  const { rerender } = render(<LoadingSpinner inCircle size="sm" />);
  const loader = screen.getByRole('status');
  expect(parseFloat(loader.style.top)).toBeCloseTo(1.076, 2);
  rerender(<LoadingSpinner inCircle size="md" />);
  expect(parseFloat(loader.style.top)).toBeCloseTo(2.151, 2);
  rerender(<LoadingSpinner size="md" />);
  expect(loader.style.top).toBe('');
});

it('selects the small tab icon and a separate home-screen icon on theme changes', () => {
  const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
  document.head.append(...html.querySelectorAll('link[data-brand-icon]'));
  for (const mode of ['dark', 'light'] as const) {
    act(() => setAppTheme(mode));
    const suffix = mode === 'dark' ? '-dark' : '';
    const active = [
      ...document.querySelectorAll<HTMLLinkElement>('link[data-brand-icon][media="all"]'),
    ];
    const files = active.map((link) => link.getAttribute('href'));
    expect(files).toEqual([
      `/favicon${suffix}-32.png`,
      `/favicon${suffix}.svg`,
      `/apple-touch-icon${suffix}.png`,
    ]);
    expect(active.map((link) => link.rel)).toEqual(['icon', 'icon', 'apple-touch-icon']);
    const svg = readFileSync('public' + files[1], 'utf8');
    expect(svg).toContain('viewBox="0 0 16 16"');
    const tab = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expectLegiblePaths(tab, tab.querySelector('rect')!.getAttribute('fill')!);
    const compact = readFileSync('public' + brand[mode].compact, 'utf8');
    for (const path of tab.querySelectorAll('path')) {
      expect(compact).toContain(path.getAttribute('d')!);
    }
    expect(svg).not.toMatch(/<image|<filter/);
    for (const index of [0, 2]) {
      const png = readFileSync('public' + files[index]);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)].join('x')).toBe(
        active[index].getAttribute('sizes')
      );
    }
  }
  const ico = readFileSync('public/favicon.ico');
  expect(ico.readUInt16LE(4)).toBe(3);
  expect([ico[6], ico[22], ico[38]]).toEqual([16, 32, 48]);
});

it('keeps the smiling close-up on the same white tile on both Mr.OneHook pages', () => {
  const root = 'src/mr-onehook/';
  const parser = new DOMParser();
  for (const page of ['index.html', 'pricing/index.html']) {
    const html = parser.parseFromString(readFileSync(root + page, 'utf8'), 'text/html');
    const icons = [...html.querySelectorAll('link[rel="icon"]')];
    expect(icons.map((link) => link.getAttribute('href'))).toEqual([
      '/favicon.png',
      '/favicon.svg',
    ]);
    expect(icons.every((link) => !link.hasAttribute('media'))).toBe(true);
  }
  const svg = readFileSync(root + 'public/favicon.svg', 'utf8');
  const tile = parser.parseFromString(svg, 'image/svg+xml');
  expect(tile.documentElement.getAttribute('viewBox')).toBe('0 0 64 64');
  expect(tile.querySelector('clipPath rect')?.getAttribute('rx')).toBe('15');
  expect(tile.querySelector('g[clip-path] > rect')?.getAttribute('fill')).toBe('#ffffff');
  expect(tile.querySelectorAll('circle[fill="#0d1b3e"]')).toHaveLength(2);
  expect(tile.querySelector('path[fill="#7d1f3d"]')).not.toBeNull();
  const png = readFileSync(root + 'public/favicon.png');
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([64, 64]);
  const ico = readFileSync(root + 'public/favicon.ico');
  expect([ico[6], ico[22], ico[38]]).toEqual([16, 32, 48]);
});

it('uses the same compact vectors at boot, full-screen and inline in both themes', () => {
  const splash = readFileSync('index.html', 'utf8');
  expect(splash).not.toMatch(/media\/brand\/[^'"]+\.png/);
  expect(splash).toContain("'/media/brand/compact-' + part + (dark ? '-dark' : '') + '.svg'");
  render(<LoadingSpinner fullScreen />);
  const [heart, one] = screen.getByRole('status').querySelectorAll('img');
  for (const mode of ['dark', 'light'] as const) {
    act(() => setAppTheme(mode));
    expect(splash).toContain(brand[mode].compactHeart);
    expect(splash).toContain(brand[mode].compactOne);
    expect(heart.getAttribute('src')).toBe(brand[mode].compactHeart);
    expect(one.getAttribute('src')).toBe(brand[mode].compactOne);
    expect(heart.classList.contains('animate-oh-flip')).toBe(true);
    expect(one.classList.contains('animate-oh-flip')).toBe(false);
  }
});
