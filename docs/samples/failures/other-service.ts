import { flow } from '@flow-wing/core';

type LoadRate = (currency: string) => number;

export const otherService = (loadRate: LoadRate, loadRateElsewhere: LoadRate) => {
  // #region
  const findRate = flow('findRate', async (currency: string, { run }) => {
    try {
      return await run(loadRate, currency);
    } catch {
      return run(loadRateElsewhere, currency);
    }
  });
  // #endregion
  return findRate;
};
