import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (file) => fileURLToPath(new URL(file, import.meta.url));

// Mutation testing runs the tests hundreds of times, so it only takes the ones of the library itself, and leaves out the
// simulations of crashes, which take the longest. On GitHub, Vitest would add a report to the summary for each of those
// runs, so only the default reporter is on.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@flow-wing\/core$/, replacement: path('packages/core/src/index.ts') },
      { find: /^@flow-wing\/cloudflare$/, replacement: path('packages/cloudflare/src/index.ts') },
      { find: /^@flow-wing\/otel$/, replacement: path('packages/otel/src/index.ts') },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    exclude: ['packages/core/test/saving/{crashes,races}.test.ts'],
    reporters: ['default'],
  },
});
