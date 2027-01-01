import type { Hooks } from 'flow-wing';

export const reportTo = (Sentry: { captureException: (error: unknown) => void }) => {
  // #region
  const sentry: Hooks = {
    when: ({ path }) => path.length === 1, // the flow itself. The path of the error names the step
    onFail: (_, error) => Sentry.captureException(error),
  };
  // #endregion
  return sentry;
};
