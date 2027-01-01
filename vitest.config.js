import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const title = `All tests, on Node.js ${process.versions.node}`;
const path = (file) => fileURLToPath(new URL(file, import.meta.url));

export default defineConfig({
  // The samples of the guides import the library by its name, as its users do
  resolve: {
    alias: [
      { find: /^flow-wing$/, replacement: path('src/index.ts') },
      { find: /^flow-wing\/(.*)$/, replacement: path('src/$1.ts') },
      { find: 'cloudflare:workers', replacement: path('docs/samples/saving/cloudflare-workers.ts') },
    ],
  },
  test: {
    coverage: { provider: 'istanbul', include: ['src/**/*.ts'], reporter: ['lcov', 'text-summary'] },
    reporters: ['default', ...(process.env.GITHUB_ACTIONS ? [['github-actions', { jobSummary: { title } }]] : [])],
  },
});
