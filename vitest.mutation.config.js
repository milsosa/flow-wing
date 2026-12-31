import { defineConfig } from 'vitest/config';

// Mutation testing runs the tests hundreds of times, so it leaves out the simulations, which take the longest. It
// also leaves out the pictures, because docs/ isn't there.
export default defineConfig({
  test: { exclude: ['node_modules', 'test/orders', 'test/pictures.test.ts', 'test/saving/{crashes,races}.test.ts'] },
});
