import type { Hook } from 'flow-wing';

export const reportTo = (Sentry: { captureException: (error: unknown) => void }) => {
  // #region
  const sentry: Hook = {
    when: ({ isOutermostFlow }) => isOutermostFlow, // the path of the error names the step
    onFail: (_, error) => Sentry.captureException(error),
  };
  // #endregion
  return sentry;
};
