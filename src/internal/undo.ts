import { toFlowError, errorToRejectWith, addUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { Scope } from '../types/step.ts';

/** Where a scope keeps how to undo the steps that ran. */
export const undoList = Symbol('undoList');
export type UndoList = (() => Promise<unknown>)[];

/** Leaves the undos to the step around this one, which can still fail and then has to undo these steps too. */
export function passUndosTo(undos: UndoList, outerUndos: UndoList | undefined): void {
  for (const undo of undos) outerUndos?.push(undo);
}

/** Undoes the newest step first, carries on if an undo fails, and returns the error to reject with. */
export async function rollBack(undos: UndoList, cause: unknown, path: readonly string[]): Promise<FlowError> {
  const undoErrors: FlowError[] = [];
  for (const undo of undos.splice(0).reverse()) {
    await undo().catch((undoCause: unknown) => undoErrors.push(toFlowError(undoCause, path)));
  }
  return addUndoErrors(toFlowError(cause, path), undoErrors);
}

/** Runs something that collects undos in its scope. If it fails, they run, and otherwise they are left to the step around it. */
export async function undoOnFailure<Out, Context>(
  scope: Scope<Context>,
  code: (scope: Scope<Context>) => Promise<Out>,
): Promise<Out> {
  const { signal, path } = scope;
  const undos: UndoList = [];
  try {
    const output = await code({ ...scope, [undoList]: undos });
    passUndosTo(undos, scope[undoList]);
    return output;
  } catch (cause) {
    throw await rollBack(undos, errorToRejectWith(cause, signal, path), path);
  }
}
