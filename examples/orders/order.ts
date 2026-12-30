// A production-style order: every call can fail, hang, answer too late, or be cut off by a crash.
// test/orders runs it through every one of those failures, alone and in pairs.
import { flow, retry, timeout } from '../../src/index.ts';
import type { FlowError, Scope, Step } from '../../src/index.ts';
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
const place = flow<Order, Services>('place')
  .also(safely(startOrder))
  .also(safely(reserveStock))
  .also(safely(chargeCard))
  .pipe(safely(shipParcel));

/**
 * `cancelOrder` records that the order is cancelled, so that no later run starts it again while a slow cancellation is
 * still on its way. The rest undoes the newest step first, and stops where it fails: no refund for a parcel that was sent.
 */
const cancel = flow<Order, Services>('cancel')
  .also(safely(cancelOrder))
  .also(safely(cancelParcel))
  .also(safely(refundCard))
  .also(safely(releaseStock));

/**
 * One undo for all the steps, instead of one beside each step. Undos beside the steps only cover this run, but an
 * earlier run may have charged the card and crashed. Cancelling what never happened is harmless.
 */
const placeOrder = flow<Order, Services>('placeOrder').pipe(place, { undo: cancel });

/**
 * Turns success or failure into the one outcome of this order. It starts a run of its own, so an order that is placed
 * stays placed if saving or publishing fails later.
 */
async function decide(order: Order, { context, path, hooks, engine }: OrderScope): Promise<Outcome> {
  const orderId = order.id;
  try {
    return { type: 'OrderShipped', orderId, tracking: await placeOrder(order, { context, path, hooks, engine }) };
  } catch (error) {
    const { message: reason, undoErrors } = error as FlowError;
    if (undoErrors.length === 0) return { type: 'OrderRejected', orderId, reason };
    if (undoErrors.some(({ cause }) => cause instanceof Refused))
      return { type: 'OrderNeedsAttention', orderId, reason };
    throw error; // Couldn't cancel it for now, so try again when the message is delivered again.
  }
}

const claim = async (order: Order, { context }: Scope<Worker>) => ({
  order,
  saved: await context.orders.claim(order.id, context.worker),
});
const save = (outcome: Outcome, { context }: Scope<Worker>) => context.orders.save(outcome, context.worker);
const publish = (outcome: Outcome, { context }: Scope<Worker>) => context.events.publish(outcome);

/** The services, and a name for whoever handles this delivery of the message. */
type Worker = Services & { readonly worker: string };

/**
 * Handles one message. If it rejects, or the process dies, the broker delivers the message again.
 * That is safe at any point: every call can be repeated, and the outcome is saved before it is published.
 */
export const onOrderPlaced = flow<Order, Worker>('onOrderPlaced')
  .pipe(safely(claim))
  .pipe('decide', ({ order, saved }, scope) => saved ?? decide(order, scope))
  .also(safely(save))
  .also(safely(publish));
