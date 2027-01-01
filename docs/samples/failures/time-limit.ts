import type { FlowScope, Step } from 'flow-wing';

export const limitTime = async (
  run: FlowScope['run'],
  callBank: Step<number, string | Promise<string>>,
  payment: number,
) => {
  // #region
  await run(callBank, payment, { timeout: 2000 }); // milliseconds
  // #endregion
};
