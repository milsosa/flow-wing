// #region
import { flow, type FlowScope, type Scope } from '@flow-wing/core';
// #endregion

interface Db {
  loadUser(id: number): Promise<{ name: string }>;
  loadOrders(id: number): Promise<string[]>;
}

export const summarize = async (db: Db) => {
  // #region
  interface Services {
    db: Db;
  }

  const loadUser = (id: number, { context }: Scope<Services>) => context.db.loadUser(id);
  const loadOrders = (id: number, { context }: Scope<Services>) => context.db.loadOrders(id);

  const summary = flow('summary', async (id: number, { run }: FlowScope<Services>) => {
    const [user, orders] = await Promise.all([run(loadUser, id), run(loadOrders, id)]);
    return `${user.name}: ${orders.length} orders`;
  });

  const text = await summary(7, { context: { db } });
  // #endregion
  return text;
};
