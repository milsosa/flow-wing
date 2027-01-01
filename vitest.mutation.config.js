import { defineConfig } from 'vitest/config';

// Mutation testing runs the tests hundreds of times, so it only takes the ones of the library itself, and leaves out the
// simulations of crashes, which take the longest. On GitHub, Vitest would add a report to the summary for each of those
// runs, so only the default reporter is on.
export default defineConfig({
  test: {
    include: ['packages/core/test/**/*.test.ts'],
    exclude: ['packages/core/test/saving/{crashes,races}.test.ts'],
    reporters: ['default'],
  },
});
