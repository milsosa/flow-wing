import { defineConfig } from 'vitest/config';

// Mutation testing runs the tests hundreds of times, so it leaves out the simulations, which take the longest.
export default defineConfig({
  test: { exclude: ['node_modules', 'test/orders', 'test/saving/{crashes,races}.test.ts'] },
});
