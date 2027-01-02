import { each, withUndo } from '@flow-wing/core';
import { flow } from './flow.ts';
import { ask, type Order } from './services.ts';

type Item = { readonly order: Order; readonly name: string };
const releaseItem = ({ order }: Item) => ask(order, 'releaseItem', 15);
const reserveItem = withUndo(function reserveItem({ order }: Item) {
  return ask(order, 'reserveItem', 25);
}, releaseItem);

const collectItems = (order: Order) => ask(order, 'collectItems', 50);
const wrapGift = (order: Order) => ask(order, 'wrapGift', 30);
const closeParcel = (order: Order) => ask(order, 'closeParcel');

export const reserveItems = flow('reserveItems', async (order: Order, { run }) => {
  await run(
    each(reserveItem, { concurrency: 2 }),
    order.items.map((name) => ({ order, name })),
  );
});

export const pack = flow('pack', async (order: Order, { run }) => {
  await run(collectItems, order);
  if (order.gift) await run(wrapGift, order);
  await run(closeParcel, order);
});
