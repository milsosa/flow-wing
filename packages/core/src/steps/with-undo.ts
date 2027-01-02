import { ownSettingsOf, withScope } from '../internal/group.ts';
import { wrapStep } from '../internal/wrap-step.ts';
import { checkOptions, mergeOptions } from '../internal/options.ts';
import { callStep } from '../internal/run-step.ts';
import { outOfReach } from '../internal/cancel.ts';
import { mark, markOf, undoList, workReporter } from '../internal/marks.ts';
import { EndedTooLate, NeverStarted, nextPlace, trustOutputType } from '../internal/journal.ts';
import { makeWorkTracker } from '../internal/track-work.ts';
import { passUndosTo, rollBack } from '../internal/undo.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope, Step, Undo, UndoScope } from '../types/step.ts';

/**
 * Gives a step an undo, which runs if the flow fails later. It gets the step's input, and its output as `scope.output`.
 *
 * It also runs when the step itself failed or was cut short, because it may still have done its work: `output` is undefined
 * then. So it must be safe to run when there is nothing to undo. `scope.stepIdempotencyKey` is there in any case, and says
 * which call of the step to undo.
 *
 * It waits until the step has really stopped working. After the flow gave up on the step, that is at most the closest `timeout`
 * around it once more, or 5 seconds without one.
 *
 * The options are for the undo, which often needs more tries than the step.
 * @example const charge = withUndo(chargeCard, refundCard, { retry: { attempts: 10 } })
 */
export function withUndo<In, Out, Context, UndoContext = Context>(
  step: Step<In, Out, Context>,
  undo: Undo<In, Awaited<Out>, UndoContext>,
  options?: StepOptions,
): Step<In, Promise<Awaited<Out>>, Context & UndoContext> {
  checkOptions(options);
  return wrapStep<In, Out, Context & UndoContext>(step, async (input, scope, call): Promise<Awaited<Out>> => {
    const label = `undo ${call.label}`;
    const place = nextPlace(scope, label);
    // Another `withUndo` around this one may have given the step its place already.
    const stepPlace = call.place ?? nextPlace(scope, call.label);
    const stepIdempotencyKey = stepPlace.idempotencyKey;
    const { reportWork, waitUntilEnded } = makeWorkTracker(markOf(scope, workReporter));
    const undoStep = async (output?: Awaited<Out>) => {
      // A step that was cut short may still do its work, and then there is nothing to undo yet.
      await waitUntilEnded();
      const undoInItsScope = withScope(
        undo,
        (ownScope: Scope<UndoContext>): UndoScope<Awaited<Out>, UndoContext> => ({
          ...ownScope,
          output,
          stepIdempotencyKey,
        }),
      );
      const undoScope = mark(outOfReach(scope), { [undoList]: undefined });
      // It takes the same lock as its step, but has a timeout and tries of its own.
      const stepOptions = mergeOptions(ownSettingsOf(step).options, call.options);
      const undoOptions = { ...stepOptions, timeout: options?.timeout, retry: options?.retry };
      return callStep(undoInItsScope, input, undoScope, { label, place, kind: 'undo', options: undoOptions });
    };
    let output: Awaited<Out>;
    try {
      // This undo covers the whole step, so the undos of the steps inside it are not needed once it's done.
      const stepScope = mark(scope, { [undoList]: undefined, [workReporter]: reportWork });
      output = await callStep(step, input, stepScope, { ...call, place: stepPlace });
    } catch (cause) {
      if (cause instanceof NeverStarted) throw cause;
      // At once, and not when the flow fails, because the flow may carry on.
      const lateOutput: Awaited<Out> | undefined =
        cause instanceof EndedTooLate ? trustOutputType(cause.output) : undefined;
      throw await rollBack([() => undoStep(lateOutput)], cause, scope.path);
    }
    passUndosTo([() => undoStep(output)], markOf(scope, undoList));
    return output;
  });
}
