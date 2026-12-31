// A production-style order: every call can fail, hang, answer too late, or be cut off by a crash.
// test/orders runs it through every one of those failures, alone and in pairs.
import { flow, retry, timeout, withUndo } from '../../src/index.ts';
import type { FlowError, FlowScope, Scope, Step } from '../../src/index.ts';
import { Refused } from './services.ts';
import type { Order, Outcome, Services } from './services.ts';

/** One second per try, three tries, and random waits so that clients don't all retry at the same moment. */
const safely = <In, Out, Context>(step: Step<In, Out, Context>) =>
  retry(timeout(step, 1000), {
    attempts: 3,
    delay: (failures) => Math.random() * 100 * 2 ** failures,
    shouldRetry: ({ cause }) => !(cause instanceof Refused), // "card declined" won't change by asking again
  });

type OrderScope = Scope<Services>;
const startOrder = ({ id }: Order, { context }: OrderScope) => context.orders.start(id);
const reserveStock = ({ id }: Order, { context }: OrderScope) => context.stock.reserve(id);
const chargeCard = ({ id }: Order, { context }: OrderScope) => context.bank.charge(id);
const shipParcel = ({ id }: Order, { context }: OrderScope) => context.courier.ship(id);

const cancelOrder = ({ id }: Order, { context }: OrderScope) => context.orders.cancel(id);
const cancelParcel = ({ id }: Order, { context }: OrderScope) => context.courier.cancel(id);
const refundCard = ({ id }: Order, { context }: OrderScope) => context.bank.refund(id);
const releaseStock = ({ id }: Order, { context }: OrderScope) => context.stock.release(id);

/** `startOrder` is refused if an earlier run began to cancel this order. */
const place = flow('place', async (order: Order, { run }: FlowScope<Services>) => {
  await run(safely(startOrder), order);
  await run(safely(reserveStock), order);
  await run(safely(chargeCard), order);
  return run(safely(shipParcel), order);
});

/**
 * `cancelOrder` records that the order is cancelled, so that no later run starts it again while a slow cancellation is
 * still on its way. The rest undoes the newest step first, and stops where it fails: no refund for a parcel that was sent.
 */
const cancel = flow('cancel', async (order: Order, { run }: FlowScope<Services>) => {
  await run(safely(cancelOrder), order);
  await run(safely(cancelParcel), order);
  await run(safely(refundCard), order);
  await run(safely(releaseStock), order);
});

/**
 * One undo for all the steps, instead of one beside each step. Undos beside the steps only cover this run, but an
 * earlier run may have charged the card and crashed. Cancelling what never happened is harmless.
 */
const placeOrder = flow('placeOrder', (order: Order, { run }: FlowScope<Services>) =>
  run(withUndo(place, cancel), order),
);

/**
 * Turns success or failure into the one outcome of this order. It starts a run of its own, so an order that is placed
 * stays placed if saving or publishing fails later.
 */
async function decide(order: Order, { context, path, hooks }: OrderScope): Promise<Outcome> {
  const orderId = order.id;
  try {
    return { type: 'OrderShipped', orderId, tracking: await placeOrder(order, { context, path, hooks }) };
  } catch (error) {
    const { message: reason, undoErrors } = error as FlowError;
    if (undoErrors.length === 0) return { type: 'OrderRejected', orderId, reason };
    if (undoErrors.some(({ cause }) => cause instanceof Refused))
      return { type: 'OrderNeedsAttention', orderId, reason };
    throw error; // Couldn't cancel it for now, so try again when the message is delivered again.
  }
}

/** Gives the outcome that an earlier run saved, if there is one. */
const claim = ({ id }: Order, { context }: Scope<Worker>) => context.orders.claim(id, context.worker);
const save = (outcome: Outcome, { context }: Scope<Worker>) => context.orders.save(outcome, context.worker);
const publish = (outcome: Outcome, { context }: Scope<Worker>) => context.events.publish(outcome);

/** The services, and a name for whoever handles this delivery of the message. */
type Worker = Services & { readonly worker: string };

/**
 * Handles one message. If it rejects, or the process dies, the broker delivers the message again.
 * That is safe at any point: every call can be repeated, and the outcome is saved before it is published.
 */
export const onOrderPlaced = flow('onOrderPlaced', async (order: Order, scope: FlowScope<Worker>) => {
  const { run } = scope;
  const saved = await run(safely(claim), order);
  const outcome = saved ?? (await decide(order, scope));
  await run(safely(save), outcome);
  await run(safely(publish), outcome);
  return outcome;
});
