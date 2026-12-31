import { defineConfig } from 'vitest/config';

const title = `All tests, on Node.js ${process.versions.node}`;

export default defineConfig({
  test: {
    coverage: { provider: 'istanbul', include: ['src/**/*.ts'], reporter: ['lcov', 'text-summary'] },
    reporters: ['default', ...(process.env.GITHUB_ACTIONS ? [['github-actions', { jobSummary: { title } }]] : [])],
  },
});
