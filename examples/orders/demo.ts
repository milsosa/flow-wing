// Handle a placed order
//
// Reserves the stock, charges the card, ships the parcel, and publishes how it ended. Every call can fail or get no answer,
// and then the order is cancelled, or a person has to look at it.
//
// Run it: node examples/orders/demo.ts
import { setTimeout as sleep } from 'node:timers/promises';
import { createRunner, logTo } from '@flow-wing/core';
import { onOrderPlaced } from './order.ts';
import { InMemory, Refused } from './services.ts';

/** Makes every call to a service take as long as it might over a network. */
const overNetwork = <Service extends object>(service: Service, ms: number) =>
  Object.fromEntries(
    Object.entries(service).map(([name, call]) => [
      name,
      async (...given: unknown[]) => {
        await sleep(ms);
        return call(...given);
      },
    ]),
  ) as Service;

/** Runs every flow of the app, and logs each step. One per app. */
const runner = createRunner({ hooks: logTo(console) });

const handleOrder = async (prepare?: (services: InMemory) => void) => {
  const services = new InMemory();
  prepare?.(services);
  const context = {
    orders: overNetwork(services.orders, 40),
    stock: overNetwork(services.stock, 80),
    payments: overNetwork(services.payments, 260),
    courier: overNetwork(services.courier, 300),
    events: overNetwork(services.events, 30),
    worker: 'worker-1',
  };
  const { type } = await runner.run(onOrderPlaced, { id: '42' }, { context });
  return `published: ${type}`;
};

const refuse = (reason: string) => () => Promise.reject(new Refused(reason));

/** What can happen. Each case tells what was published. */
export const cases = {
  'Everything works': () => handleOrder(),
  'The card is declined': () =>
    handleOrder(({ payments }) => {
      payments.charge = refuse('card declined');
    }),
  'The courier fails once': () =>
    handleOrder(({ courier }) => {
      const { ship } = courier;
      let calls = 0;
      courier.ship = (orderId) => (++calls === 1 ? Promise.reject(new Error('connection lost')) : ship(orderId));
    }),
  'The parcel is refused, and so is the refund': () =>
    handleOrder(({ payments, courier }) => {
      courier.ship = refuse('address unknown');
      payments.refund = refuse('account closed');
    }),
};

if (import.meta.main) {
  for (const [title, run] of Object.entries(cases)) {
    console.log(title);
    console.log(`  ${await run()}`);
  }
}
