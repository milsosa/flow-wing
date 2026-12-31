import { expect, it } from 'vitest';
import { faultPairs, simulateAll, singleFaults } from './simulation.ts';

// `simulateAll` throws when an order is left half done, or when anyone is told something that isn't true.

it('ships when nothing fails', async () => {
  const [alone, twice] = await simulateAll([{ faults: [] }, { faults: [], duplicate: true }]);
  expect([alone?.result, twice?.result]).toEqual(['shipped', 'shipped']);
});

it('survives every failure of every call', async () => {
  await simulateAll(singleFaults);
});

it('survives every failure when the message is delivered to two workers at once', async () => {
  await simulateAll(singleFaults.map((single) => ({ ...single, duplicate: true })));
});

it('survives every pair of failures', { timeout: 120_000 }, async () => {
  await simulateAll(faultPairs);
});
