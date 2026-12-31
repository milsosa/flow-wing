import { selfStopping } from '../internal/self-stopping.ts';
import { checkedLimit, mapConcurrently } from '../internal/map-concurrently.ts';
import { callStep } from '../internal/run-step.ts';
import type { ConcurrencyOptions } from '../types/options.ts';
import type { Step } from '../types/step.ts';

/**
 * Runs one step for every item of an array, concurrently, and keeps the order.
 * @example flow<string[]>().pipe(each(loadUser, { concurrency: 5 })) // resolves to User[]
 */
export function each<Item, Out, Context>(
  step: Step<Item, Out, Context>,
  options?: ConcurrencyOptions,
): Step<readonly Item[], Promise<Awaited<Out>[]>, Context> {
  const limit = checkedLimit(options);

  return selfStopping('each', (items, scope) =>
    mapConcurrently(items, limit, scope, (item, itemScope, index) =>
      callStep(step, item, itemScope, { label: `[${index}]` }),
    ),
  );
}
