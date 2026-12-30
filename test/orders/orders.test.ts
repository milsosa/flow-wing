import { expect, it } from 'vitest';
import { draw } from '../../scripts/pictures/order-failures.ts';
import type { Results } from '../../scripts/pictures/order-failures.ts';
import { pairs, simulateAll, singles } from './simulation.ts';

// `simulateAll` throws when an order is left half done, or when anyone is told something that isn't true.

const results: { singles?: Results['singles']; pairs?: Results['pairs'] } = {};

it('ships when nothing fails', async () => {
  const [alone, twice] = await simulateAll([{ faults: [] }, { faults: [], duplicate: true }]);
  expect([alone?.result, twice?.result]).toEqual(['shipped', 'shipped']);
});

it('survives every failure of every call', async () => {
  results.singles = await simulateAll(singles);
});

it('survives every failure when the message is delivered to two workers at once', async () => {
  await simulateAll(singles.map((single) => ({ ...single, duplicate: true })));
});

it('survives every pair of failures', { timeout: 120_000 }, async () => {
  results.pairs = await simulateAll(pairs);
});

// Drawn from the results above. After a change that should alter it, run: npm run pictures
it('matches the picture in the docs', async () => {
  const { singles, pairs } = results;
  if (!singles || !pairs) return; // Only some of the tests were run.
  await expect(draw({ singles, pairs })).toMatchFileSnapshot('../../docs/order-failures.svg');
});
