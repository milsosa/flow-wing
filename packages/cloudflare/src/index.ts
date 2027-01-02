import type { Journal } from '@flow-wing/core';

/** The part of a `WorkflowEvent` that is used here. */
interface Event {
  readonly instanceId: string;
}

/** The part of a `WorkflowStep` that is used here. */
interface Steps {
  do(name: string, callback: () => Promise<never>): Promise<unknown>;
}

/**
 * Records the steps of a run in Cloudflare Workflows, so that it carries on after a crash. Outputs have to be plain data.
 * @example await placeOrder(event.payload, { context, journal: cloudflare(event, step) })
 */
export const cloudflare = (event: Event, step: Steps): Journal => ({
  id: event.instanceId,
  // The platform has a type of its own for what it can save.
  record: ({ name }, work) => step.do(name, work as () => Promise<never>),
});
