// Run with npx tsx scripts/export-link-previews.ts from the client root.
// Uses the same typefaces as the two clients and the same SVG as the public header.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { brand } from '../src/lib/brand';
import {
  DEFAULT_SHARE_IMAGE,
  ROUTE_SEO,
  SHARE_IMAGE_HEIGHT,
  SHARE_IMAGE_WIDTH,
} from '../src/config/seo-routes';

const cards = [
  [
    DEFAULT_SHARE_IMAGE,
    'Intentional dating',
    'One real connection,',
    'at a time. No endless swiping.',
  ],
  [
    ROUTE_SEO['/messenger'].image,
    'OneHook Messenger',
    'Encrypted. Recoverable.',
    'Free forever. On every device.',
  ],
  [
    ROUTE_SEO['/science'].image,
    'The science of one',
    'Considered introductions.',
    'What we look for and what we never do.',
  ],
  [
    ROUTE_SEO['/pricing'].image,
    'Memberships',
    'Free, Super &amp; Infinity.',
    'Compare plans and start for free.',
  ],
];

const fonts = process.env.ONEHOOK_FONTS ?? '../OneHookPlatform/android/app/src/main/res/font';
const data = (file: string) => readFileSync(file).toString('base64');
const style = `
  @font-face {font-family: Inter; src: url(data:font/ttf;base64,${data(fonts + '/inter_regular.ttf')}); font-weight: 400}
  @font-face {font-family: Inter; src: url(data:font/ttf;base64,${data(fonts + '/inter_semibold.ttf')}); font-weight: 600}
  @font-face {font-family: Playfair; src: url(data:font/ttf;base64,${data(fonts + '/playfair_black_italic.ttf')})}
  body {text-rendering: geometricPrecision; background: #fdfdfd; color: #1a1a1a; font-family: Inter; margin: 0}
  main {position: absolute; inset: 40px; border: 2px solid #e5e5e5}
  img {position: absolute; left: 132px; top: 206px; width: 248px}
  div {position: absolute; left: 470px; line-height: 1; white-space: nowrap}
  .category {top: 153px; color: #737373; font-size: 22px; font-weight: 600; letter-spacing: 6px; text-transform: uppercase}
  .name {top: 214px; font: 120px/1 Playfair}
  .headline {top: 361px; font-size: 44px; font-weight: 600}
  .description {top: 421px; font-size: 30px; color: #737373}
  .domain {top: 523px; font-size: 22px; font-weight: 600; color: #737373}
`;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({
    viewport: { width: SHARE_IMAGE_WIDTH, height: SHARE_IMAGE_HEIGHT },
  });
  for (const [image, category, headline, description] of cards) {
    if (!image) throw new Error(`Missing link preview path for ${category}`);
    await page.setContent(`<!doctype html><style>${style}</style><main></main>
      <img src="data:image/svg+xml;base64,${data('public' + brand.light.compact)}" alt="">
      <div class="category">${category}</div>
      <div class="name">OneHook.</div>
      <div class="headline">${headline}</div>
      <div class="description">${description}</div>
      <div class="domain">onehook.club</div>`);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: 'public' + image });
  }
} finally {
  await browser.close();
}
