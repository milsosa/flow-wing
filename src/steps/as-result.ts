import { toFlowError } from '../errors.ts';
import { layered } from '../internal/layer.ts';
import { callStep } from '../internal/run-step.ts';
import type { Result } from '../types/options.ts';
import type { Step } from '../types/step.ts';

/**
 * Turns a step's failure into a value, so the flow carries on. Cancelling the run still stops it.
 * @example flow<string>().pipe(asResult(loadUser)).pipe((user) => (user.ok ? user.value : guest))
 */
export function asResult<In, Out, Context>(
  step: Step<In, Out, Context>,
): Step<In, Promise<Result<Awaited<Out>>>, Context> {
  return layered(step.name, async (input, scope, call) => {
    try {
      return { ok: true, value: await callStep(step, input, scope, { ...call, handled: true }) };
    } catch (error) {
      if (scope.signal.aborted) throw error;
      return { ok: false, error: toFlowError(error, scope.path) };
    }
  });
}
