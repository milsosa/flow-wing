import { priceOf, threeTimes, type Order, type Services } from './services.ts';

export const plain = ({ reserveStock, chargeCard, shipParcel }: Services) => {
  // #region
  async function placeOrder(order: Order) {
    const total = priceOf(order.items);
    await threeTimes(() => reserveStock(order.id, order.items));
    await chargeCard({ orderId: order.id, total });
    await shipParcel(order);
    return total;
  }
  // #endregion
  return placeOrder;
};
