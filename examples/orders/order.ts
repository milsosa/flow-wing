// A production-style order: every call can fail, hang, answer too late, or be cut off by a crash.
// test/orders runs it through every one of those failures, alone and in pairs.
import { flow, FlowError, retry, timeout } from '../../src/index.ts';
import type { Run, Step } from '../../src/index.ts';
import { Refused } from './services.ts';
import type { Order, Outcome, Services } from './services.ts';

/** One second per try, three tries, and random waits so that clients don't all retry at the same moment. */
const safely = <In, Out>(step: Step<In, Out, Services>) =>
  retry(timeout(step, 1000), {
    attempts: 3,
    delay: (failures) => Math.random() * 100 * 2 ** failures,
    when: ({ cause }) => !(cause instanceof Refused), // "card declined" won't change by asking again
  });

const steps = flow<Order, Services>('steps')
  .pipe(
    'start',
    safely(async (order, { context }) => {
      await context.orders.start(order.id); // refused if an earlier run began to cancel this order
      return order;
    }),
  )
  .pipe(
    'reserve',
    safely(async (order, { context }) => {
      await context.stock.reserve(order.id);
      return order;
    }),
  )
  .pipe(
    'charge',
    safely(async (order, { context }) => {
      await context.bank.charge(order.id);
      return order;
    }),
  )
  .pipe(
    'ship',
    safely((order, { context }) => context.courier.ship(order.id)),
  );

/**
 * First it records that the order is cancelled, so that no later run starts it again while a slow cancellation is still on
 * its way. Then it undoes the newest step first, and stops where it fails: no refund for a parcel that was sent.
 */
const cancelOrder = flow<Order, Services>('cancelOrder')
  .pipe(
    'cancel order',
    safely(async (order, { context }) => {
      await context.orders.cancel(order.id);
      return order;
    }),
  )
  .pipe(
    'cancel parcel',
    safely(async (order, { context }) => {
      await context.courier.cancel(order.id);
      return order;
    }),
  )
  .pipe(
    'refund',
    safely(async (order, { context }) => {
      await context.bank.refund(order.id);
      return order;
    }),
  )
  .pipe(
    'release',
    safely((order, { context }) => context.stock.release(order.id)),
  );

/**
 * One undo for all the steps, instead of one beside each step. Undos beside the steps only cover this run, but an
 * earlier run may have charged the card and crashed. Cancelling what never happened is harmless.
 */
export const placeOrder = flow<Order, Services>('placeOrder').pipe('steps', steps, { undo: cancelOrder });

/**
 * Turns success or failure into the one outcome of this order. It starts a run of its own, so an order that is placed
 * stays placed if saving or publishing fails later.
 */
async function decide(order: Order, { context, path, middleware }: Run<Services>): Promise<Outcome> {
  try {
    return {
      type: 'OrderShipped',
      orderId: order.id,
      tracking: await placeOrder(order, { context, path, middleware }),
    };
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    const failed = { orderId: order.id, reason: error.message };
    if (error.undoErrors.length === 0) return { type: 'OrderRejected', ...failed };
    if (error.undoErrors.some(({ cause }) => cause instanceof Refused))
      return { type: 'OrderNeedsAttention', ...failed };
    throw error; // Couldn't cancel it for now, so try again when the message is delivered again.
  }
}

/**
 * Handles one message. If it rejects, or the process dies, the broker delivers the message again.
 * That is safe at any point: every call can be repeated, and the outcome is saved before it is published.
 */
export const onOrderPlaced = flow<{ order: Order; worker: string }, Services>('onOrderPlaced')
  .pipe(
    'claim',
    safely(async ({ order, worker }, { context }) => ({
      order,
      worker,
      saved: await context.orders.claim(order.id, worker),
    })),
  )
  .pipe('decide', async ({ order, worker, saved }, run) => ({
    worker,
    outcome: saved ?? (await decide(order, run)),
  }))
  .pipe(
    'save',
    safely(async ({ outcome, worker }, { context }) => {
      await context.orders.save(outcome, worker);
      return outcome;
    }),
  )
  .pipe(
    'publish',
    safely((outcome, { context }) => context.events.publish(outcome)),
  );
