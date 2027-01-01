import type { Runner } from 'flow-wing';

export const stopWith = (
  process: { once(signal: 'SIGTERM', listener: () => void): unknown; exit(): void },
  runner: Runner,
) => {
  // #region
  process.once('SIGTERM', () => runner.shutdown().then(() => process.exit()));
  // #endregion
};
