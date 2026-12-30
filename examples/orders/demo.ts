// Run it: node examples/orders/demo.ts
import type { Middleware } from '../../src/index.ts';
import { onOrderPlaced } from './order.ts';
import { InMemory, Refused } from './services.ts';

const log: Middleware = async ({ path, kind }, next) => {
  if (path.includes('timeout')) return next(); // only the steps we named ourselves
  const name = `${kind === 'undo' ? 'undo ' : ''}${path.join(' > ')}`;
  try {
    const output = await next();
    console.log('  ok    ', name);
    return output;
  } catch (error) {
    console.log('  failed', name);
    throw error;
  }
};

async function run(title: string, services: InMemory) {
  console.log(`\n${title}`);
  const message = { order: { id: '42' }, worker: 'worker-1' };
  await onOrderPlaced(message, { context: services, middleware: [log] });
  console.log(services.published);
}

await run('Everything works', new InMemory());

const declined = new InMemory();
declined.bank.charge = () => Promise.reject(new Refused('card declined'));
await run('The card is declined', declined);

const flaky = new InMemory();
const { ship } = flaky.courier;
let calls = 0;
flaky.courier.ship = (orderId) => (++calls === 1 ? Promise.reject(new Error('connection lost')) : ship(orderId));
await run('The courier fails once', flaky);

const stuck = new InMemory();
stuck.courier.ship = () => Promise.reject(new Refused('address unknown'));
stuck.bank.refund = () => Promise.reject(new Refused('account closed'));
await run('The parcel is refused, and so is the refund', stuck);
