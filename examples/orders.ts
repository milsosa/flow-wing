// Runs offline: node examples/orders.ts
// An event-driven order: ignores duplicate messages, rolls back on failure, and publishes what happened.
import { match, P } from 'ts-pattern';
import { attempt, flow, retry, timeout } from '../src/index.ts';
import type { Around, Attempt } from '../src/index.ts';

interface Order {
  id: string;
  item: string;
  card: string;
}

interface Context {
  bank: Bank;
}

class Bank {
  private readonly charges = new Map<string, string>();

  // The order id makes both calls safe to repeat: an order is charged at most once, and refunded at most once.
  async charge(orderId: string, card: string) {
    if (card === 'declined') throw new Error('card declined');
    this.charges.set(orderId, card);
  }

  async refund(orderId: string) {
    if (this.charges.get(orderId) === 'closed account') throw new Error('account is closed');
    this.charges.delete(orderId);
  }
}

const say = (text: string) => console.log(`    ${text}`);

// Steps and undos are plain functions. They don't know about each other, or about events.
const reserveStock = async (order: Order) => {
  say(`reserved a ${order.item}`);
  return order;
};
const releaseStock = async (order: Order) => say(`released the ${order.item}`);

const chargeCard = async (order: Order, { context }: { context: Context }) => {
  await context.bank.charge(order.id, order.card);
  say('charged the card');
  return order;
};
const refundCard = async (order: Order, { context }: { context: Context }) => {
  await context.bank.refund(order.id);
  say('refunded the card, if it was charged');
};

const ship = async (order: Order) => {
  if (order.item === 'piano') throw new Error('no courier takes a piano');
  return { orderId: order.id, tracking: `TRACK-${order.id}` };
};

// If a step fails, the undos run in reverse order before the flow rejects.
const placeOrder = flow<Order, Context>('placeOrder')
  .pipe('reserve', reserveStock, { undo: releaseStock })
  .pipe('charge', timeout(chargeCard, 500), { undo: retry(timeout(refundCard, 500), { attempts: 3, delay: 10 }) })
  .pipe('ship', ship);

// The edge of the system: events come in and go out here, and nowhere else.
const seen = new Set<string>(); // a database table with a unique key, in real life
const context: Context = { bank: new Bank() };

async function onOrderPlaced(message: { id: string; order: Order }, publish: (event: object) => void) {
  if (seen.has(message.id)) return say('seen before, ignored');
  seen.add(message.id);

  const result = await flow<Order, Context>('onOrderPlaced').pipe(attempt(placeOrder))(message.order, {
    context,
    around,
  });
  publish(toEvent(message.order.id, result));
}

const toEvent = (orderId: string, result: Attempt<{ orderId: string; tracking: string }>) =>
  match(result)
    .with({ ok: true, value: P.select() }, (shipment) => ({ type: 'OrderShipped', ...shipment }))
    // Something could not be undone, so a person has to look at it.
    .with({ ok: false, error: { undoErrors: [P.any, ...P.array()] } }, ({ error }) => ({
      type: 'OrderNeedsAttention',
      orderId,
      reason: error.message,
    }))
    .with({ ok: false }, ({ error }) => ({ type: 'OrderRejected', orderId, reason: error.message }))
    .exhaustive();

// The lifecycle hook wraps every step. Here it only logs the steps of placeOrder that fail.
const around: Around = async ({ path, kind }, next) => {
  try {
    return await next();
  } catch (error) {
    if (path.length === 4) say(`${kind} failed: ${path.at(-1)}`);
    throw error;
  }
};

const messages = [
  { id: 'm1', order: { id: '1', item: 'lamp', card: 'visa' } },
  { id: 'm1', order: { id: '1', item: 'lamp', card: 'visa' } }, // brokers deliver a message twice now and then
  { id: 'm2', order: { id: '2', item: 'desk', card: 'declined' } },
  { id: 'm3', order: { id: '3', item: 'piano', card: 'visa' } },
  { id: 'm4', order: { id: '4', item: 'piano', card: 'closed account' } },
];

for (const message of messages) {
  console.log(`OrderPlaced ${message.order.id}: ${message.order.item}, ${message.order.card}`);
  await onOrderPlaced(message, (event) => console.log('  ->', event));
}
