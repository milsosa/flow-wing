import { expect, it } from 'vitest';
import { createRunner } from '@flow-wing/core';
import { onOrderPlaced } from '../../orders/order.ts';
import { InMemory } from '../../orders/services.ts';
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

it('ships when the app shuts down during the charge and the message is delivered again', async () => {
  const services = new InMemory();
  const { charge } = services.payments;
  const reachedCharge = Promise.withResolvers<void>();
  const allowCharge = Promise.withResolvers<void>();
  let calls = 0;
  services.payments.charge = async (orderId) => {
    if (++calls === 1) {
      reachedCharge.resolve();
      await allowCharge.promise;
    }
    return charge(orderId);
  };

  const runner = createRunner();
  const first = runner.run(onOrderPlaced, { id: '42' }, { context: { ...services, worker: 'worker-1' } });
  await reachedCharge.promise;
  const stopped = runner.shutdown({ timeout: 0 });
  await expect(first).rejects.toThrow('the app is shutting down');
  await stopped;
  allowCharge.resolve();

  const second = await createRunner().run(
    onOrderPlaced,
    { id: '42' },
    { context: { ...services, worker: 'worker-1' } },
  );
  expect(second.type).toBe('OrderShipped');
  expect(services.published).toEqual([second]);
});
