import { withUndo } from '@flow-wing/core';
import { flow } from './flow.ts';
import { ask, type Order } from './services.ts';

const refundCard = (order: Order) => ask(order, 'refundCard', 30);
const refundWallet = (order: Order) => ask(order, 'refundWallet');
const cancelInvoice = (order: Order) => ask(order, 'cancelInvoice');

const confirmCard = (order: Order) => ask(order, 'confirmCard', 40);
const chargeCard = withUndo(function chargeCard(order: Order) {
  return ask(order, 'chargeCard', 50);
}, refundCard);
const chargeWallet = withUndo(function chargeWallet(order: Order) {
  return ask(order, 'chargeWallet', 40);
}, refundWallet);
const checkCredit = (order: Order) => ask(order, 'checkCredit', 35);
const createInvoice = withUndo(function createInvoice(order: Order) {
  return ask(order, 'createInvoice', 30);
}, cancelInvoice);

/** Three ways to pay. Each one can be taken back. */
export const pay = flow('pay', async (order: Order, { run }) => {
  switch (order.payBy) {
    case 'card':
      await run(confirmCard, order);
      await run(chargeCard, order);
      break;
    case 'wallet':
      await run(chargeWallet, order);
      break;
    case 'invoice':
      await run(checkCredit, order);
      await run(createInvoice, order);
      break;
  }
});
