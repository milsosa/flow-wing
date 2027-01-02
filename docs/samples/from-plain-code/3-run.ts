import { flow } from '@flow-wing/core';
import { priceOf, threeTimes, type Order, type Services } from './services.ts';

export const withSteps = ({ reserveStock, chargeCard, shipParcel }: Services) => {
  // #region
  const reserveItems = ({ id, items }: Order) => reserveStock(id, items); // two arguments become one

  const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
    const total = priceOf(order.items);
    await threeTimes(() => run(reserveItems, order));
    await run(chargeCard, { orderId: order.id, total });
    await run(shipParcel, order);
    return total;
  });
  // #endregion
  return placeOrder;
};
