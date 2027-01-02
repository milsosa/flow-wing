import { withUndo } from '@flow-wing/core';
import { clearCustoms } from './customs.ts';
import { flow } from './flow.ts';
import { ask, type Order } from './services.ts';

const askFastCourier = (order: Order) => ask(order, 'askFastCourier', 40);
const askCheapCourier = (order: Order) => ask(order, 'askCheapCourier', 30);
const cancelCourier = (order: Order) => ask(order, 'cancelCourier');
const bookCourier = withUndo(function bookCourier(order: Order) {
  return ask(order, 'bookCourier', 45);
}, cancelCourier);
const printLabel = (order: Order) => ask(order, 'printLabel', 15);
const handOver = (order: Order) => ask(order, 'handOver', 35);

/** Asks two couriers for a price, and books one. A parcel for another country goes through customs. */
export const deliver = flow('deliver', async (order: Order, { run }) => {
  await Promise.all([run(askFastCourier, order), run(askCheapCourier, order)]);
  await run(bookCourier, order);
  if (order.country !== 'Germany') await run(clearCustoms, order);
  await run(printLabel, order);
  await run(handOver, order);
});
