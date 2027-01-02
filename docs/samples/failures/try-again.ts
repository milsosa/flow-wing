import type { FlowScope, Step } from '@flow-wing/core';

export const tryAgain = async (
  run: FlowScope['run'],
  callPaymentService: Step<number, string | Promise<string>>,
  payment: number,
) => {
  // #region
  await run(callPaymentService, payment, { timeout: 2000, retry: { attempts: 3 } }); // 3 tries, of 2 seconds each
  // #endregion
};
