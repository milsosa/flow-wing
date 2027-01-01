import { toFlowError } from '../errors.ts';
import { wrapStep } from '../internal/wrap-step.ts';
import { callStep } from '../internal/run-step.ts';
import type { Result } from '../types/options.ts';
import type { Step } from '../types/step.ts';

/**
 * Turns a step's failure into a value, so the flow carries on. Cancelling the run still stops it.
 *
 * For steps that run at once, where one failure must not end the others. For a single step, `try` works as in any function.
 * @example const invites = await run(each(asResult(sendInvite)), friends)
 */
export function asResult<In, Out, Context>(
  step: Step<In, Out, Context>,
): Step<In, Promise<Result<Awaited<Out>>>, Context> {
  return wrapStep(step, async (input, scope, call) => {
    try {
      return { ok: true, value: await callStep(step, input, scope, { ...call, handled: true }) };
    } catch (error) {
      if (scope.signal.aborted) throw error;
      return { ok: false, error: toFlowError(error, scope.path) };
    }
  });
}
