import { logTo, type Hook, type Logger } from '@flow-wing/core';

interface Around {
  console: Logger;
  alertOnDecline: Hook['onEnd'];
  openTelemetry: () => Hook;
}

export const someSteps = ({ console, alertOnDecline, openTelemetry }: Around) => {
  // #region
  const hooks: Hook[] = [
    logTo(console), // every step
    { when: ({ name }) => name === 'chargeCard', onEnd: alertOnDecline }, // a function of your own, for one step
    { ...openTelemetry(), when: ({ path }) => path.length <= 2 }, // the flow and its own steps, nothing deeper
  ];
  // #endregion
  return hooks;
};
