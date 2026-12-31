import { selfStopping } from '../internal/self-stopping.ts';
import { assertPositiveInteger } from '../internal/assert.ts';
import { checkOptions } from '../internal/options.ts';
import { mapConcurrently } from '../internal/map-concurrently.ts';
import { callStep } from '../internal/run-step.ts';
import type { EachOptions } from '../types/options.ts';
import type { Step } from '../types/step.ts';

/**
 * Runs one step for every item of an array, concurrently, and keeps the order.
 * @example flow<string[]>().pipe(each(loadUser, { concurrency: 5 })) // resolves to User[]
 */
export function each<Item, Out, Context>(
  step: Step<Item, Out, Context>,
  options: EachOptions = {},
): Step<readonly Item[], Promise<Awaited<Out>[]>, Context> {
  const { concurrency = Infinity, ...stepOptions } = options;
  if (concurrency !== Infinity) assertPositiveInteger('concurrency', concurrency);
  checkOptions(stepOptions);

  return selfStopping('each', (items, scope) =>
    mapConcurrently(items, concurrency, scope, (item, itemScope, index) =>
      callStep(step, item, itemScope, { label: `[${index}]`, options: stepOptions }),
    ),
  );
}
