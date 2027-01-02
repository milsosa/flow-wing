// #region
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from '@flow-wing/cloudflare';
// #endregion
import { flow, type FlowScope, type Scope } from '@flow-wing/core';

type Order = number;
interface Db {
  save(order: Order, idempotencyKey: string): string;
}
interface Env {
  DB: Db;
}

const placeOrder = flow('placeOrder', (order: Order, { run }: FlowScope<{ db: Db }>) =>
  run(function saveOrder(order: Order, { context, idempotencyKey }: Scope<{ db: Db }>) {
    return context.db.save(order, idempotencyKey);
  }, order),
);

// #region
// Cloudflare Workflows
export class OrderWorkflow extends WorkflowEntrypoint<Env, Order> {
  async run(event: WorkflowEvent<Order>, step: WorkflowStep) {
    const context = { db: this.env.DB }; // whatever your steps need
    return placeOrder(event.payload, { context, journal: cloudflare(event, step) });
  }
}
// #endregion
