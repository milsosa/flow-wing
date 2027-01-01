import { defineConfig } from 'vitest/config';

// Mutation testing runs the tests hundreds of times, so it leaves out the simulations, which take the longest. It
// also leaves out the pictures and the samples, because docs/ isn't there. On GitHub, Vitest would add a report to the
// summary for each of those runs, so only the default reporter is on.
export default defineConfig({
  test: {
    exclude: [
      'node_modules',
      'test/orders',
      'test/pictures.test.ts',
      'test/samples',
      'test/saving/{crashes,races}.test.ts',
    ],
    reporters: ['default'],
  },
});
