import { toFlowError } from '../errors.ts';
import { markHandled } from '../internal/handled.ts';
import type { Attempt } from '../types/options.ts';
import type { Step } from '../types/step.ts';
import { wrap } from './wrap.ts';

/**
 * Turns a step's failure into a value, so the flow carries on. Cancelling the run still stops it.
 * @example flow<string>().pipe(attempt(loadUser)).pipe((result) => (result.ok ? result.value : guest))
 */
export function attempt<In, Out, Context>(
  step: Step<In, Out, Context>,
): Step<In, Promise<Attempt<Awaited<Out>>>, Context> {
  return wrap(step, async (_, scope, call): Promise<Attempt<Awaited<Out>>> => {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      if (scope.signal.aborted) throw error;
      const failed = { ok: false, error: toFlowError(error, scope.path) } as const;
      markHandled(failed, failed.error, scope.path);
      return failed;
    }
  });
}
