import { toFlowError, withUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { StepOptions } from '../types/flow.ts';
import type { Scope, Step } from '../types/step.ts';
import { callStep, createScope } from './run-step.ts';

/** Where a scope keeps how to undo the steps that ran. */
export const undoList = Symbol('undoList');
export type UndoList = (() => Promise<unknown>)[];

/** Runs a step, and first notes how to undo it, because a step that fails may still have done its work. */
export async function callWithUndo<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
  label: string,
  undo: StepOptions<In, Awaited<Out>, Context>['undo'],
): Promise<Awaited<Out>> {
  if (!undo) return callStep(step, input, scope, label);

  let output: Awaited<Out> | undefined = undefined; // stays so if the step fails
  scope[undoList]?.push(() => {
    // Undoing has to work after the run was cancelled, so it gets a signal of its own.
    const undoScope = createScope({ ...scope, signal: new AbortController().signal, [undoList]: [] });
    return callStep((_, stepScope) => undo(input, { ...stepScope, output }), input, undoScope, `undo ${label}`, 'undo');
  });
  // This undo covers the whole step, so the undos of the steps inside it are not needed once it's done.
  output = await callStep(step, input, createScope({ ...scope, [undoList]: [] }), label);
  return output;
}

/** Undoes the newest step first, carries on if an undo fails, and returns the error to reject with. */
export async function rollBack(undos: UndoList, cause: unknown, path: readonly string[]): Promise<FlowError> {
  const undoErrors: FlowError[] = [];
  for (const undo of undos.splice(0).reverse()) {
    await undo().catch((undoCause: unknown) => undoErrors.push(toFlowError(undoCause, path)));
  }
  return withUndoErrors(toFlowError(cause, path), undoErrors);
}
