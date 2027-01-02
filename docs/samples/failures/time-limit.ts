import type { FlowScope, Step } from '@flow-wing/core';

export const limitTime = async (
  run: FlowScope['run'],
  callPaymentService: Step<number, string | Promise<string>>,
  payment: number,
) => {
  // #region
  await run(callPaymentService, payment, { timeout: 2000 }); // milliseconds
  // #endregion
};
