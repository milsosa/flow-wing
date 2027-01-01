import { it } from 'vitest';
import { faults, faultPairs, simulateAll } from './simulation.ts';

// `simulateAll` throws when an order is left half done, or when anyone is told something that isn't true.

it(
  'survives calls that take effect minutes later, when another worker has the order',
  { timeout: 120_000 },
  async () => {
    const late = faultPairs.filter(({ pair }) => pair.some(({ failure }) => failure === 'done too late'));
    await simulateAll(late.map((scenario) => ({ ...scenario, lateBy: 100_000 })));
  },
);

it('survives up to five random failures, with duplicates and very late answers', { timeout: 120_000 }, async () => {
  // A fixed seed gives the same scenarios on every run. Try others with SEED=2 pnpm test.
  let seed = Number(process.env['SEED'] ?? 1);
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const scenarios = Array.from({ length: Number(process.env['RUNS'] ?? 5000) }, () => ({
    faults: Array.from({ length: 1 + random(5) }, () => faults[random(faults.length)]!),
    duplicate: random(2) === 0,
    lateBy: 1000 * (2 + random(150)),
  }));
  await simulateAll(scenarios);
});
