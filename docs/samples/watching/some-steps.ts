import { logTo, type Hooks, type Logger } from 'flow-wing';

interface Around {
  console: Logger;
  alertOnDecline: Hooks['onEnd'];
  openTelemetry: () => Hooks;
}

export const someSteps = ({ console, alertOnDecline, openTelemetry }: Around) => {
  // #region
  const hooks: Hooks[] = [
    logTo(console), // every step
    { when: ({ name }) => name === 'chargeCard', onEnd: alertOnDecline }, // a function of your own, for one step
    { ...openTelemetry(), when: ({ path }) => path.length <= 2 }, // the flow and its own steps, nothing deeper
  ];
  // #endregion
  return hooks;
};
