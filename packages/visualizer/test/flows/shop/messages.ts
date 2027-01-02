import { asResult } from '@flow-wing/core';
import { flow } from './flow.ts';
import { ask, type Order } from './services.ts';

const sendEmail = (order: Order) => ask(order, 'sendEmail', 30);
const sendText = (order: Order) => ask(order, 'sendText', 20);
const addPoints = (order: Order) => ask(order, 'addPoints', 25);

/** The order stands, even if a message doesn't get through. */
export const tellCustomer = flow('tellCustomer', async (order: Order, { run }) => {
  await Promise.all([run(asResult(sendEmail), order), run(asResult(sendText), order), run(asResult(addPoints), order)]);
});
