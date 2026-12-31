import { layered } from '../internal/layer.ts';
import { checkOptions } from '../internal/options.ts';
import { callStep, createScope } from '../internal/run-step.ts';
import { handOver, rollBack, undoList } from '../internal/undo.ts';
import type { UndoList } from '../internal/undo.ts';
import type { StepOptions } from '../types/options.ts';
import type { Step, Undo } from '../types/step.ts';

/**
 * Gives a step an undo, which runs if the flow fails later. It gets the step's input, and its output as `scope.output`.
 *
 * It also runs when the step itself failed or was cut short, because it may still have done its work: `output` is undefined
 * then. So it must be safe to run when there is nothing to undo.
 *
 * The options are for the undo, which often needs more tries than the step.
 * @example const charge = withUndo(chargeCard, refundCard, { retry: { attempts: 10 } })
 */
export function withUndo<In, Out, Context>(
  step: Step<In, Out, Context>,
  undo: Undo<In, Awaited<Out>, Context>,
  options?: StepOptions,
): Step<In, Promise<Awaited<Out>>, Context> {
  checkOptions(options);
  return layered<In, Out, Context>(step.name, async (input, scope, call): Promise<Awaited<Out>> => {
    let output: Awaited<Out> | undefined = undefined; // stays so if the step fails
    const undoStep: Step<In, unknown, Context> = (_, undoScope) => undo(input, { ...undoScope, output });
    const label = `undo ${call.label || scope.path.at(-1)}`;
    const undos: UndoList = [
      // Undoing has to work after the run was cancelled, so it gets a signal of its own.
      () => {
        const signal = new AbortController().signal;
        return callStep(undoStep, input, createScope({ ...scope, signal, [undoList]: [] }), {
          label,
          kind: 'undo',
          options,
        });
      },
    ];
    try {
      // This undo covers the whole step, so the undos of the steps inside it are not needed once it's done.
      output = await callStep(step, input, createScope({ ...scope, [undoList]: [] }), call);
    } catch (cause) {
      // At once, and not when the flow fails, because the flow may carry on.
      throw await rollBack(undos, cause, scope.path);
    }
    handOver(undos, scope[undoList]);
    return output;
  });
}
