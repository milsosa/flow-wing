import type { Hook } from '@flow-wing/core';

export const reportTo = (Sentry: { captureException: (error: unknown) => void }) => {
  // #region
  const sentry: Hook = {
    when: ({ path }) => path.length === 1, // the flow itself. The path of the error names the step
    onFail: (_, error) => Sentry.captureException(error),
  };
  // #endregion
  return sentry;
};
