import { defineConfig } from 'vitest/config';

// Mutation testing runs the tests hundreds of times, so it leaves out the order simulation, which takes half a minute.
export default defineConfig({ test: { exclude: ['node_modules', 'test/orders'] } });
