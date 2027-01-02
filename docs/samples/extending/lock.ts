import { createFlow, each, type Plugin } from '@flow-wing/core';

interface Withdrawal {
  account: string;
}

export const lockAccounts = (lock: Plugin<string>, withdraw: (withdrawal: Withdrawal) => Promise<void>) => {
  const flow = createFlow({ plugins: { lock } });
  // #region
  const withdrawAll = flow('withdrawAll', (withdrawals: Withdrawal[], { run }) =>
    run(each(flow('withdrawOne', withdraw, { lock: ({ account }) => account })), withdrawals),
  );
  // #endregion
  return withdrawAll;
};
