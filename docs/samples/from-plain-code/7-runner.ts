import { createRunner, logTo, type Flow, type Logger } from '@flow-wing/core';
import type { Order } from './services.ts';

export const logged = async (
  placeOrder: Flow<Order, number>,
  order: Order,
  request: { signal: AbortSignal },
  console: Logger,
) => {
  // #region
  const runner = createRunner({ hooks: logTo(console) }); // one for the whole app

  await runner.run(placeOrder, order, { signal: request.signal });
  // #endregion
};
