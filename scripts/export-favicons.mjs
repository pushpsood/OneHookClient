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

  const mr = new URL('../src/mr-onehook/public/', import.meta.url);
  for (const suffix of ['', '-dark']) {
    const source = readFileSync(new URL(`media/brand/compact${suffix}.svg`, assets), 'utf8');
    const paths = source.match(/<path [^>]+>/g);
    if (paths?.length !== 2) throw new Error('Expected compact heart and numeral paths');
    const [ring, digit] = paths;
    const tile = suffix ? '#121212' : '#FDFDFD';
    const tab = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
  <rect width="16" height="16" rx="3.25" fill="${tile}"/>
  <g transform="translate(0.875 1.25) scale(.375)">
    ${ring}
    ${digit}
  </g>
</svg>
`;
    save(`favicon${suffix}.svg`, tab);
    save(`favicon${suffix}-32.png`, await rasterize(tab, 32));
    if (!suffix) save('favicon.ico', await fallback(tab));

    // Same 48-unit tile as the native app icons. Old links still receive compact artwork.
    const touch = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <rect width="48" height="48" fill="${tile}"/>
      <g transform="translate(5 6)">${ring}${digit}</g>
    </svg>`;
    for (const size of [180, 512]) {
      const icon = await rasterize(touch, size);
      save(`media/brand/icon${suffix}-${size}.png`, icon);
      if (size === 180) save(`apple-touch-icon${suffix}.png`, icon);
    }
    for (const [name, layer] of [['heart', ring], ['one', digit], ['mark', ring + digit]]) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -1 38 38">${layer}</svg>`;
      save(`media/brand/${name}${suffix}.png`, await rasterize(svg, 512));
    }
    if (!suffix) {
      for (const [name, size] of [['onehook.webp', 120], ['onehook-mark.webp', 512]]) {
        const url = await page.evaluate(async ({ source, size }) => {
          const img = new Image();
          img.src = 'data:image/svg+xml,' + encodeURIComponent(source);
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = size;
          const height = (size * 36) / 38;
          canvas.getContext('2d').drawImage(img, 0, (size - height) / 2, size, height);
          return canvas.toDataURL('image/webp', 1);
        }, { source, size });
        writeFileSync(new URL(name, mr), Buffer.from(url.split(',')[1], 'base64'));
      }
    }
  }

  // Mr.OneHook is a separate site with a fixed white tile in either browser theme.
  const face = readFileSync(new URL('favicon.svg', mr), 'utf8');
  writeFileSync(new URL('favicon.png', mr), await rasterize(face, 64));
  writeFileSync(new URL('favicon.ico', mr), await fallback(face));
} finally {
  await browser.close();
}
