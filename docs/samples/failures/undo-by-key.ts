import { withUndo } from '@flow-wing/core';
import type { Scope, UndoScope } from '@flow-wing/core';

interface Order {
  id: string;
}

export const chargeWithRefund = (chargeCard: (order: Order, scope: Scope) => Promise<Response>) => {
  // #region
  const refundCard = (order: Order, { signal, idempotencyKey, stepIdempotencyKey }: UndoScope) =>
    fetch('https://payments.example/refunds', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ orderId: order.id, chargeKey: stepIdempotencyKey }),
      signal,
    });

  const charge = withUndo(chargeCard, refundCard);
  // #endregion
  return charge;
};
