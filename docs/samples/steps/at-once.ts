import { flow, type Step } from '@flow-wing/core';

interface Services {
  loadUser: Step<string, string | Promise<string>>;
  loadOrders: Step<string, string | Promise<string>>;
  loadPlan: Step<string, string | Promise<string>>;
  write: (page: { user: string; orders: string; plan: string }) => string;
}

export const atOnce = ({ loadUser, loadOrders, loadPlan, write }: Services) => {
  // #region
  const createReport = flow('createReport', async (id: string, { run }) => {
    const [user, orders, plan] = await Promise.all([run(loadUser, id), run(loadOrders, id), run(loadPlan, id)]);
    return run(write, { user, orders, plan });
  });
  // #endregion
  return createReport;
};
