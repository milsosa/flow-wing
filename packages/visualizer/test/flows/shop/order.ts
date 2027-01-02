import { withUndo } from '@flow-wing/core';
import { checkOrder } from './check.ts';
import { deliver } from './delivery.ts';
import { flow } from './flow.ts';
import { tellCustomer } from './messages.ts';
import { pay } from './payment.ts';
import { ask, type Order } from './services.ts';
import { pack, reserveItems } from './warehouse.ts';

const markCancelled = (order: Order) => ask(order, 'markCancelled');
const saveOrder = withUndo(function saveOrder(order: Order) {
  return ask(order, 'saveOrder');
}, markCancelled);
const applyVoucher = (order: Order) => ask(order, 'applyVoucher');
const calculateTax = (order: Order) => ask(order, 'calculateTax', 15);
const closeOrder = (order: Order) => ask(order, 'closeOrder', 15);

/** A whole order in a web shop, from the click to the parcel. Each part is a flow in a file of its own. */
export const handleOrder = flow('handleOrder', async (order: Order, { run }) => {
  await run(checkOrder, order);
  await run(saveOrder, order);
  if (order.voucher) await run(applyVoucher, order);
  await run(calculateTax, order);
  await run(reserveItems, order);
  await run(pay, order);
  await run(pack, order);
  await run(deliver, order);
  await run(closeOrder, order);
  await run(tellCustomer, order);
});

const order = { items: ['a lamp', 'a chair', 'a rug'], payBy: 'card', country: 'Germany' } as const;
const handle = (given: Order) =>
  handleOrder(given).then(
    () => 'The order is on its way',
    (error: Error) => `Cancelled: ${error.message}`,
  );

export const cases = {
  'Everything works': () => handle({ ...order, id: 'A1' }),
  'To another country, as a gift': () =>
    handle({
      ...order,
      id: 'A2',
      country: 'Norway',
      gift: true,
      voucher: 'SPRING',
      payBy: 'wallet',
      trouble: { payDuty: 'once: customs is busy' },
    }),
  'Customs says no': () => handle({ ...order, id: 'A3', country: 'Norway', trouble: { submitPapers: 'not allowed' } }),
  'The card is declined': () => handle({ ...order, id: 'A4', trouble: { chargeCard: 'card declined' } }),
  'A text message fails': () => handle({ ...order, id: 'A5', payBy: 'invoice', trouble: { sendText: 'no signal' } }),
};
