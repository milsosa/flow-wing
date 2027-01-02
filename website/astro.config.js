import { basename, join } from 'node:path';
import { defineConfig } from 'astro/config';
import { fileAsFunction } from './as-function.js';
import { demoClock } from './demo-clock.js';
import { repository } from './repository.js';

export default defineConfig({
  // Pages keep their addresses, such as hooks.html, and find their files wherever the site is served
  build: { format: 'file', assets: 'assets', assetsPrefix: '.' },
  devToolbar: { enabled: false },
  vite: {
    build: { rolldownOptions: { output: { keepNames: true } } }, // the demos show the names of their steps
    plugins: [fileAsFunction(), demoClock()],
    // Scripts and styles find files the same way. They are all in one folder
    experimental: {
      renderBuiltUrl: (file, { hostType }) => (hostType === 'css' ? basename(file) : { relative: true }),
    },
    resolve: { alias: { '@flow-wing/core': join(repository, 'packages/core/src/index.ts') } },
  },
});
