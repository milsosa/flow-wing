// #region
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from 'flow-wing/cloudflare';
// #endregion
import { flow, type FlowScope } from 'flow-wing';

type Order = number;
interface Db {
  save(order: Order): string;
}
interface Env {
  DB: Db;
}

const placeOrder = flow('placeOrder', (order: Order, { run }: FlowScope<{ db: Db }>) =>
  run(function saveOrder(order: Order, { context }: { context: { db: Db } }) {
    return context.db.save(order);
  }, order),
);

// #region
// Cloudflare Workflows
export class OrderWorkflow extends WorkflowEntrypoint<Env, Order> {
  async run({ payload }: WorkflowEvent<Order>, step: WorkflowStep) {
    const context = { db: this.env.DB }; // whatever your steps need
    return placeOrder(payload, { context, saveWith: cloudflare(step) });
  }
}
// #endregion
