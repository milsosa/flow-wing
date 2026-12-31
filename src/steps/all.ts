import { selfStopping } from '../internal/self-stopping.ts';
import { mapConcurrently } from '../internal/map-concurrently.ts';
import { callStep } from '../internal/run-step.ts';
import type { Step } from '../types/step.ts';

/**
 * Gives the same input to every step, runs them concurrently, and collects the results by key.
 * @example flow<string>().pipe(all({ user: loadUser, posts: loadPosts })) // resolves to { user, posts }
 */
export function all<In, Out extends Record<string, unknown>, Context>(steps: {
  [Key in keyof Out]: Step<In, Out[Key], Context>;
}): Step<In, Promise<{ [Key in keyof Out]: Awaited<Out[Key]> }>, Context> {
  const entries = Object.entries<Step<In, Out[keyof Out], Context>>(steps);

  return selfStopping('all', async (input, scope) => {
    const results = await mapConcurrently(entries, Infinity, scope, async ([key, step], itemScope) => [
      key,
      await callStep(step, input, itemScope, { label: key }),
    ]);
    return Object.fromEntries(results);
  });
}
