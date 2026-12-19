import { createElement } from 'react';
import { resolve } from 'node:path';
import { renderToString } from 'react-dom/server';
import { build } from 'vite';
import { Introduction } from '../src/mr-onehook/Introduction';

// Keep both pages out of the app's dist and pre-render the
// same markup that the browser hydrates for crawlers and social previews.
await build({
  configFile: false,
  root: resolve('src/mr-onehook'),
  build: {
    outDir: resolve('dist-infra/mr-onehook'),
    emptyOutDir: true,
    rollupOptions: {
      input: [resolve('src/mr-onehook/index.html'), resolve('src/mr-onehook/pricing/index.html')],
    },
  },
  plugins: [
    {
      name: 'render-introduction',
      transformIndexHtml: (html, ctx) =>
        html.replace('<!--intro-->', () =>
          renderToString(
            createElement(Introduction, { pricing: ctx.path === '/pricing/index.html' })
          )
        ),
    },
  ],
});
