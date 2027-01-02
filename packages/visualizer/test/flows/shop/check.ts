import { flow } from './flow.ts';
import { ask, type Order } from './services.ts';

const loadCustomer = (order: Order) => ask(order, 'loadCustomer', 30);
const loadProducts = (order: Order) => ask(order, 'loadProducts', 45);
const checkAddress = (order: Order) => ask(order, 'checkAddress', 25);
const rateRisk = async (order: Order) => {
  await ask(order, 'rateRisk');
  return order.items.length > 5 ? 'high' : 'low';
};
const askForReview = (order: Order) => ask(order, 'askForReview', 60);

/** Looks up everything about the order, and asks a person if it looks risky. */
export const checkOrder = flow('checkOrder', async (order: Order, { run }) => {
  await Promise.all([run(loadCustomer, order), run(loadProducts, order), run(checkAddress, order)]);
  const risk = await run(rateRisk, order);
  if (risk === 'high') await run(askForReview, order);
});
