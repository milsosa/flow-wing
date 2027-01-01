import type { Journal } from './types/flow.ts';

/** The part of a `WorkflowStep` that is used here. */
interface Steps {
  do(name: string, callback: () => Promise<never>): Promise<unknown>;
}

/**
 * Records the steps of a run in Cloudflare Workflows, so that it carries on after a crash. Outputs have to be plain data.
 * @example await placeOrder(order, { context, journal: cloudflare(step) })
 */
export const cloudflare = (step: Steps): Journal => ({
  // The platform has a type of its own for what it can save.
  record: ({ name }, work) => step.do(name, work as () => Promise<never>),
});
