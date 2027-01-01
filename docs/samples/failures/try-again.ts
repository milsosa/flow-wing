import type { FlowScope, Step } from 'flow-wing';

export const tryAgain = async (
  run: FlowScope['run'],
  callBank: Step<number, string | Promise<string>>,
  payment: number,
) => {
  // #region
  await run(callBank, payment, { timeout: 2000, retry: { attempts: 3 } }); // 3 tries, of 2 seconds each
  // #endregion
};
