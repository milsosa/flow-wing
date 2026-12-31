import { selfStopping } from '../internal/self-stopping.ts';
import { checkedLimit, mapConcurrently } from '../internal/map-concurrently.ts';
import { callStep } from '../internal/run-step.ts';
import type { ConcurrencyOptions } from '../types/options.ts';
import type { Step } from '../types/step.ts';

/**
 * Gives the same input to every step, runs them concurrently, and collects the results by key.
 * @example flow<string>().pipe(all({ user: loadUser, posts: loadPosts })) // resolves to { user, posts }
 */
export function all<In, Out extends Record<string, unknown>, Context>(
  steps: { [Key in keyof Out]: Step<In, Out[Key], Context> },
  options?: ConcurrencyOptions,
): Step<In, Promise<{ [Key in keyof Out]: Awaited<Out[Key]> }>, Context> {
  const entries = Object.entries<Step<In, Out[keyof Out], Context>>(steps);
  const limit = checkedLimit(options);

  return selfStopping('all', async (input, scope) => {
    const results = await mapConcurrently(entries, limit, scope, async ([key, step], itemScope) => [
      key,
      await callStep(step, input, itemScope, { label: key }),
    ]);
    return Object.fromEntries(results);
  });
}
