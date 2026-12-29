// Run with node scripts/export-favicons.mjs after updating the compact brand or Mr.OneHook face vectors.
// Requires Chromium for playwright-core, or set CHROME_PATH to a local Chrome executable.
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const assets = new URL('../public/', import.meta.url);
const save = (file, bytes) => writeFileSync(new URL(file, assets), bytes);

// Legacy browsers and crawlers can request /favicon.ico directly. Embed the PNGs at native sizes.
function ico(entries) {
  const header = Buffer.alloc(6 + 16 * entries.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach(({ size, png }, i) => {
    const pos = 6 + i * 16;
    header[pos] = header[pos + 1] = size;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(png.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...entries.map(({ png }) => png)]);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage();
  async function rasterize(svg, size) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      '<style>body{margin:0}svg{display:block;width:100%;height:100%}</style>' + svg
    );
    return page.screenshot({ omitBackground: true });
  }

  async function fallback(svg) {
    const entries = [];
    for (const size of [16, 32, 48]) {
      entries.push({ size, png: await rasterize(svg, size) });
    }
    return ico(entries);
  }

  for (const suffix of ['', '-dark']) {
    const source = readFileSync(new URL(`media/brand/compact${suffix}.svg`, assets), 'utf8');
    const [ring, digit] = [...source.matchAll(/<path fill="(#[\dA-F]+)" d="([^"]+)"\/>/gi)];
    const tile = suffix ? '#121820' : '#FDFDFD';
    // Give the tab its own background, even if the browser and app themes differ.
    // At 16 px the numeral needs a two-pixel stem and a pixel-aligned base.
    const tab = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
  <rect width="16" height="16" rx="3.25" fill="${tile}"/>
  <path transform="translate(0.875 1.25) scale(.375)" fill="${ring[1]}" stroke="${ring[1]}" stroke-width=".85" stroke-linejoin="round" d="${ring[2]}"/>
  <path fill="${digit[1]}" d="M7.5 4H9V10H10V11H6V10H7V6.2Q6.5 6.55 5.75 6.75V5.3Q6.9 4.95 7.5 4Z"/>
</svg>
`;
    save(`favicon${suffix}.svg`, tab);
    save(`favicon${suffix}-32.png`, await rasterize(tab, 32));
    if (!suffix) save('favicon.ico', await fallback(tab));
    // Home-screen shortcuts have room for the full compact mark and a safe inset.
    const touch = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <rect width="48" height="48" fill="${tile}"/>
      <g transform="translate(5 6)">${ring[0]}${digit[0]}</g>
    </svg>`;
    save(`apple-touch-icon${suffix}.png`, await rasterize(touch, 180));
  }

  // Mr.OneHook is a separate site with a fixed white tile in either browser theme.
  const mr = new URL('../src/mr-onehook/public/', import.meta.url);
  const face = readFileSync(new URL('favicon.svg', mr), 'utf8');
  writeFileSync(new URL('favicon.png', mr), await rasterize(face, 64));
  writeFileSync(new URL('favicon.ico', mr), await fallback(face));
} finally {
  await browser.close();
}
