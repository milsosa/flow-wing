import type { Scope } from 'flow-wing';

interface Order {
  id: string;
}

// #region
const chargeCard = (order: Order, { signal, idempotencyKey }: Scope) =>
  fetch('https://payments.example/charges', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(order),
    signal,
  });
// #endregion
export { chargeCard };
