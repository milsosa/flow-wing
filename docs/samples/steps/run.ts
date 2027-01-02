import type { FlowScope, Step } from '@flow-wing/core';

interface Services {
  loadRates: () => number[];
  loadUser: (id: string) => string;
  loadOrders: Step<string, string[] | Promise<string[]>>;
}

export const runSteps = async (run: FlowScope['run'], id: string, { loadRates, loadUser, loadOrders }: Services) => {
  // #region
  await run(loadRates); // needs no input
  await run(loadUser, id);
  await run(loadOrders, id, { timeout: 3000 }); // only this step gets 3 seconds
  // #endregion
};
