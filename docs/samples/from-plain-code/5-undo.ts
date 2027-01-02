import { createFlow, withUndo, type Scope, type UndoScope } from '@flow-wing/core';
import { priceOf, type Order, type Payment, type Services } from './services.ts';

export const withUndos = ({ reserveStock, releaseStock, chargeCard, refundCard, shipParcel }: Services) => {
  const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } });
  // #region
  const reserveItems = ({ items }: Order, { idempotencyKey }: Scope) => reserveStock(idempotencyKey, items);
  const releaseItems = (_: Order, { stepIdempotencyKey }: UndoScope) => releaseStock(stepIdempotencyKey);
  const payOrder = (payment: Payment, { idempotencyKey }: Scope) => chargeCard({ ...payment, id: idempotencyKey });
  const refundOrder = (_: Payment, { stepIdempotencyKey }: UndoScope) => refundCard(stepIdempotencyKey);

  const reserve = withUndo(reserveItems, releaseItems);
  const pay = withUndo(payOrder, refundOrder);

  const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
    const total = priceOf(order.items);
    await run(reserve, order);
    await run(pay, { orderId: order.id, total }, { retry: false });
    await run(shipParcel, order);
    return total;
  });
  // #endregion
  return placeOrder;
};
