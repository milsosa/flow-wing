import type { Flow, Scope } from '@flow-wing/core';
import type { Order, Services } from './services.ts';

export const passOn = ({ reserveStock }: Services) => {
  // #region
  const reserveItems = ({ id, items }: Order, { signal }: Scope) => reserveStock(id, items, signal);
  // #endregion
  return reserveItems;
};

export const stopWith = async (placeOrder: Flow<Order, number>, order: Order, request: { signal: AbortSignal }) => {
  // #region
  await placeOrder(order, { signal: request.signal }); // stops when the customer leaves
  // #endregion
};
