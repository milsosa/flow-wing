import { flow } from '@flow-wing/core';
import { priceOf, threeTimes, type Order, type Services } from './services.ts';

export const wrapped = ({ reserveStock, chargeCard, shipParcel }: Services) => {
  // #region
  const placeOrder = flow('placeOrder', async (order: Order) => {
    const total = priceOf(order.items);
    await threeTimes(() => reserveStock(order.id, order.items));
    await chargeCard({ orderId: order.id, total });
    await shipParcel(order);
    return total;
  });
  // #endregion
  return placeOrder;
};
