import type { FlowScope, Step } from '@flow-wing/core';

export class CardDeclined extends Error {}

export const whichErrors = async (
  run: FlowScope['run'],
  callPaymentService: Step<number, string | Promise<string>>,
  payment: number,
) => {
  // #region
  await run(callPaymentService, payment, {
    retry: { attempts: 3, shouldRetry: ({ cause }) => !(cause instanceof CardDeclined) }, // an error of your own
  });
  // #endregion
};
