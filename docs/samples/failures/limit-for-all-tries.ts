import { flow, type FlowScope, type Step } from '@flow-wing/core';

interface Order {
  id: number;
}

export const limitAllTries = async (
  run: FlowScope['run'],
  chargeCard: Step<Order, void | Promise<void>>,
  order: Order,
) => {
  // #region
  const charge = flow('charge', (order: Order, { run }) =>
    run(chargeCard, order, { timeout: 1000, retry: { attempts: 5 } }),
  );

  await run(charge, order, { timeout: 5000 });
  // #endregion
};
