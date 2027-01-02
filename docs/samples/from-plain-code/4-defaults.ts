import { createFlow } from '@flow-wing/core';
import { priceOf, type Order, type Services } from './services.ts';

export const withDefaults = ({ reserveStock, chargeCard, shipParcel }: Services) => {
  const reserveItems = ({ id, items }: Order) => reserveStock(id, items);
  // #region
  const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } }); // for every step

  const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
    const total = priceOf(order.items);
    await run(reserveItems, order);
    await run(chargeCard, { orderId: order.id, total }, { retry: false }); // never charge twice
    await run(shipParcel, order);
    return total;
  });
  // #endregion
  return placeOrder;
};
