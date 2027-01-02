import { withUndo } from '@flow-wing/core';
import { flow } from './flow.ts';
import { ask, type Order } from './services.ts';

const describeGoods = (order: Order) => ask(order, 'describeGoods');
const refundDuty = (order: Order) => ask(order, 'refundDuty', 15);
const payDuty = withUndo(function payDuty(order: Order) {
  return ask(order, 'payDuty', 30);
}, refundDuty);
const submitPapers = (order: Order) => ask(order, 'submitPapers', 40);

export const clearCustoms = flow('clearCustoms', async (order: Order, { run }) => {
  await run(describeGoods, order);
  await run(payDuty, order);
  await run(submitPapers, order);
});
