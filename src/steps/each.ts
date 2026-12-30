import { builtIn } from '../internal/built-in.ts';
import { createMapper } from '../internal/concurrently.ts';
import { callStep } from '../internal/run-step.ts';
import type { Concurrency } from '../types/built-in-steps.ts';
import type { Step } from '../types/step.ts';

/**
 * Runs one step for every item of an array, concurrently, and keeps the order.
 * @example flow<string[]>().pipe(each(loadUser, { concurrency: 5 })) // resolves to User[]
 */
export function each<Item, Out, Context>(
  step: Step<Item, Out, Context>,
  options?: Concurrency,
): Step<readonly Item[], Promise<Awaited<Out>[]>, Context> {
  const mapConcurrently = createMapper(options);

  return builtIn('each', (items, scope) =>
    mapConcurrently(items, scope, (item, childScope, index) => callStep(step, item, childScope, `[${index}]`)),
  );
}
