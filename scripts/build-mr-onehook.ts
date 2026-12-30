import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { resolve } from 'node:path';
import { renderToString } from 'react-dom/server';
import { build } from 'vite';
import { brand } from '../src/lib/brand';
import { Introduction } from '../src/mr-onehook/Introduction';

// The two hosts are deployed separately. Use the same routes for the HTML and sitemap.
const pages = ['/', '/pricing'].map((route) => ({
  path: route === '/' ? '/index.html' : `${route}/index.html`,
  canonical: `https://mr.onehook.club${route}`,
}));
const sitemap =
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
  pages.map(({ canonical }) => `  <url><loc>${canonical}</loc></url>`).join('\n') +
  '\n</urlset>\n';

// Keep both pages out of the app's dist and pre-render the
// same markup that the browser hydrates for crawlers and social previews.
await build({
  configFile: false,
  root: resolve('src/mr-onehook'),
  build: {
    outDir: resolve('dist-infra/mr-onehook'),
    emptyOutDir: true,
    rollupOptions: {
      input: pages.map(({ path }) => resolve('src/mr-onehook', path.slice(1))),
    },
  },
  plugins: [
    {
      name: 'render-introduction',
      buildStart() {
        // This site has a separate origin. Ship the same logo at the same URL on both hosts.
        const fileName = brand.light.compact.slice(1);
        this.emitFile({ type: 'asset', fileName, source: readFileSync(resolve('public', fileName)) });
        for (const name of ['sitemap-pages.xml', 'sitemap.xml']) {
          this.emitFile({ type: 'asset', fileName: name, source: sitemap });
        }
      },
      transformIndexHtml(html, ctx) {
        const page = pages.find(({ path }) => path === ctx.path);
        if (!page || !html.includes(`<link rel="canonical" href="${page.canonical}"`)) {
          throw new Error(`Mr.OneHook sitemap and page canonical disagree for ${ctx.path}`);
        }
        return html.replace('<!--intro-->', () =>
          renderToString(
            createElement(Introduction, { pricing: ctx.path === '/pricing/index.html' })
          )
        );
      },
    },
  ],
});
