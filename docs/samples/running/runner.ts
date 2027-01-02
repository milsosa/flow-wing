import { createRunner, flow, logTo, type FlowScope, type Journal } from '@flow-wing/core';

interface Order {
  id: string;
}
interface Db {
  orders: string[];
  /** The saved steps of each run. */
  steps: Map<string, unknown>;
}

export const lines: string[] = [];
const console = { info: (line: string) => lines.push(line), error: (line: string) => lines.push(line) };
const saveIn = (db: Db, id: string): Journal => ({
  id,
  async record({ name }, work) {
    const key = `${id}: ${name}`;
    if (!db.steps.has(key)) db.steps.set(key, await work());
    return db.steps.get(key);
  },
});
const saveOrder = ({ id }: Order, { context }: { context: { db: Db } }) => void context.db.orders.push(id);
const placeOrder = flow('placeOrder', (order: Order, { run }: FlowScope<{ db: Db }>) => run(saveOrder, order));
export const db: Db = { orders: [], steps: new Map() };

// #region
export const runner = createRunner({
  hooks: logTo(console), // watches every run
  journal: (id) => saveIn(db, id), // saves the steps of every run
});
// #endregion

export const start = async (order: Order) => {
  // #region
  await runner.run(placeOrder, order, { id: order.id, context: { db } });
  // #endregion
};
