import { flow } from '@flow-wing/core';

interface Services {
  loadUser: (id: string) => string;
  loadOrders: (id: string) => string[];
  sendEmail: (account: { user: string; orders: string[] }) => void;
}

export const flowInFlow = ({ loadUser, loadOrders, sendEmail }: Services) => {
  // #region
  const loadAccount = flow('loadAccount', async (id: string, { run }) => ({
    user: await run(loadUser, id),
    orders: await run(loadOrders, id),
  }));

  const sendReport = flow('sendReport', async (id: string, { run }) => {
    const account = await run(loadAccount, id);
    await run(sendEmail, account);
  });
  // #endregion
  return sendReport;
};
