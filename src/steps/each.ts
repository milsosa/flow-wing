import { group } from '../internal/group.ts';
import { withInnerSteps } from '../internal/inner-steps.ts';
import { assertPositiveInteger } from '../internal/assert.ts';
import { checkOptions } from '../internal/options.ts';
import { callStep } from '../internal/run-step.ts';
import type { EachOptions } from '../types/options.ts';
import type { Step } from '../types/step.ts';

/**
 * Runs one step for every item of an array, concurrently, and keeps the order. The first failure cancels the rest.
 * @example const users = await run(each(loadUser, { concurrency: 5 }), ids)
 */
export function each<Item, Out, Context>(
  step: Step<Item, Out, Context>,
  options: EachOptions = {},
): Step<readonly Item[], Promise<Awaited<Out>[]>, Context> {
  const { concurrency = Infinity, ...stepOptions } = options;
  if (concurrency !== Infinity) assertPositiveInteger('concurrency', concurrency);
  checkOptions(stepOptions);

  const run: Step<readonly Item[], Promise<Awaited<Out>[]>, Context> = (items, scope) =>
    withInnerSteps(scope, async (start) => {
      const results = new Array<Awaited<Out>>(items.length);
      const queue = items.entries();
      // Workers share one queue, so each item is taken once.
      const worker = async () => {
        for (const [index, item] of queue) {
          results[index] = await start((signal) =>
            callStep(step, item, { ...scope, signal }, { label: `[${index}]`, options: stepOptions }),
          );
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
      return results;
    });
  return group('each', run, run);
}
