import { NonRetryableError } from 'cloudflare:workflows';
import { messageOf } from './errors.ts';
import type { SaveWith } from './types/flow.ts';

/** The part of a `WorkflowStep` that is used here. */
interface Steps {
  do(name: string, callback: () => Promise<never>): Promise<unknown>;
}

/**
 * Saves the steps of a run in Cloudflare Workflows, so that it carries on after a crash. The platform doesn't try a failed step
 * again, because the step's own `retry` already did.
 *
 * Outputs have to be plain data. A saved error comes back with its message only.
 * @example await placeOrder(order, { context, saveWith: cloudflare(step) })
 */
export const cloudflare =
  (step: Steps): SaveWith =>
  (name, work) =>
    // The platform has a type of its own for what it can save.
    step.do(
      name,
      () =>
        work().catch((error: unknown) => {
          throw new NonRetryableError(messageOf(error));
        }) as Promise<never>,
    );
