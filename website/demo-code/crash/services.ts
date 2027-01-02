// The stock, the payment service and the courier. Made-up servers answer here, which keep running while the shop is down.
import type { Scope } from '@flow-wing/core';

export interface Order {
  id: string;
}
const call = async (path: string, { id }: Order, { signal }: Scope) => {
  const answer = await fetch(`${process.env.SERVICES}/${path}`, { method: 'POST', body: id, signal });
  if (!answer.ok) throw new Error(await answer.text());
};

export const reserveStock = (order: Order, scope: Scope) => call('stock/reserve', order, scope);
export const releaseStock = (order: Order, scope: Scope) => call('stock/release', order, scope);
export const chargeCard = (order: Order, scope: Scope) => call('payments/charge', order, scope);
export const refundCard = (order: Order, scope: Scope) => call('payments/refund', order, scope);
export const shipParcel = (order: Order, scope: Scope) => call('courier/ship', order, scope);
