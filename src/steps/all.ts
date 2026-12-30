import { builtIn } from '../internal/built-in.ts';
import { createMapper } from '../internal/concurrently.ts';
import { callStep } from '../internal/run-step.ts';
import type { Concurrency } from '../types/built-in-steps.ts';
import type { Step } from '../types/step.ts';

/**
 * Gives the same input to every step, runs them concurrently, and collects the results by key.
 * @example flow<string>().pipe(all({ user: loadUser, posts: loadPosts })) // resolves to { user, posts }
 */
export function all<In, Out extends Record<string, unknown>, Context>(
  steps: { [Key in keyof Out]: Step<In, Out[Key], Context> },
  options?: Concurrency,
): Step<In, Promise<{ [Key in keyof Out]: Awaited<Out[Key]> }>, Context> {
  const entries = Object.entries<Step<In, Out[keyof Out], Context>>(steps);
  const mapConcurrently = createMapper(options);

  return builtIn('all', async (input, scope) => {
    const results = await mapConcurrently(entries, scope, async ([key, step], childScope) => [
      key,
      await callStep(step, input, childScope, key),
    ]);
    return Object.fromEntries(results);
  });
}
