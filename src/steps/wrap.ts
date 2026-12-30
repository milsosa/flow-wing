import { selfStopping } from '../internal/self-stopping.ts';
import { callStep, createScope } from '../internal/run-step.ts';
import type { Scope, Step } from '../types/step.ts';

/**
 * Changes how a step runs, without adding a step: the result has the step's name, and paths and hooks only show the step.
 * `attempt`, `retry` and `timeout` are made with it, and so can your own.
 *
 * `call()` runs the step with the same input, as often as you like or not at all. Give it a signal if the step should be able
 * to stop earlier than the run does.
 * @example
 * const cached = <Out>(step: Step<string, Out>, cache: Map<string, Awaited<Out>>) =>
 *   wrap(step, async (key, _, call) => {
 *     if (!cache.has(key)) cache.set(key, await call());
 *     return cache.get(key)!;
 *   });
 */
export function wrap<In, Out, Result, Context>(
  step: Step<In, Out, Context>,
  around: (input: In, scope: Scope<Context>, call: (signal?: AbortSignal) => Promise<Awaited<Out>>) => Promise<Result>,
): Step<In, Promise<Result>, Context> {
  const wrapped: Step<In, Promise<Result>, Context> = (input, scope) =>
    around(input, scope, (extra) => {
      // Without a name, it runs as a part of this step.
      const inside: Step<In, Promise<Awaited<Out>>, Context> = (_, insideScope) => {
        const signal = extra ? AbortSignal.any([insideScope.signal, extra]) : insideScope.signal;
        return callStep(step, input, createScope({ ...insideScope, signal }), '');
      };
      return scope.run(selfStopping('', inside), input);
    });
  return Object.defineProperty(wrapped, 'name', { value: step.name });
}
