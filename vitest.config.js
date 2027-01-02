import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const title = `All tests, on Node.js ${process.versions.node}`;
const path = (file) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  // The samples and the examples import the library by its name, as its users do
  resolve: {
    alias: [
      { find: /^@flow-wing\/core$/, replacement: path('packages/core/src/index.ts') },
      { find: /^@flow-wing\/cloudflare$/, replacement: path('packages/cloudflare/src/index.ts') },
      { find: /^@flow-wing\/otel$/, replacement: path('packages/otel/src/index.ts') },
      { find: 'cloudflare:workers', replacement: path('docs/samples/saving/cloudflare-workers.ts') },
    ],
  },
  test: {
    include: ['{packages/*,docs,examples}/test/**/*.test.ts'],
    coverage: { provider: 'istanbul', include: ['packages/*/src/**/*.ts'], reporter: ['lcov', 'text-summary'] },
    reporters: ['default', ...(process.env.GITHUB_ACTIONS ? [['github-actions', { jobSummary: { title } }]] : [])],
  },
});
