import { createElement } from 'react';
import { resolve } from 'node:path';
import { renderToString } from 'react-dom/server';
import { build } from 'vite';
import { Introduction } from '../src/mr-onehook/Introduction';

// One independent static entry. Keep it out of the app's dist and pre-render the
// same markup that the browser hydrates for crawlers and social previews.
await build({
  configFile: false,
  root: resolve('src/mr-onehook'),
  build: { outDir: resolve('dist-infra/mr-onehook'), emptyOutDir: true },
  plugins: [
    {
      name: 'render-introduction',
      transformIndexHtml: (html) =>
        html.replace('<!--intro-->', () => renderToString(createElement(Introduction))),
    },
  ],
});
