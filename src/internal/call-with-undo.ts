import type { StepOptions } from '../types/flow.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { Scope, Step } from '../types/step.ts';
import { locked } from './locked.ts';
import { callStep, createScope } from './run-step.ts';
import { undoList } from './undo.ts';

/** Runs a step, and first notes how to undo it, because a step that fails may still have done its work. */
export async function callWithUndo<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
  label: string,
  { undo, lock }: StepOptions<In, Awaited<Out>, Context>,
): Promise<Awaited<Out>> {
  const call = <Result>(
    todo: Step<In, Result, Context>,
    ...rest: [scope: Scope<Context>, label: string, kind?: StepInfo['kind']]
  ): Promise<Awaited<Result>> => (lock ? callStep(locked(todo, lock), input, ...rest) : callStep(todo, input, ...rest));
  if (!undo) return call(step, scope, label);

  let output: Awaited<Out> | undefined = undefined; // stays so if the step fails
  scope[undoList]?.push(() => {
    // Undoing has to work after the run was cancelled, so it gets a signal of its own.
    const undoScope = createScope({ ...scope, signal: new AbortController().signal, [undoList]: [] });
    return call((_, stepScope) => undo(input, { ...stepScope, output }), undoScope, `undo ${label}`, 'undo');
  });
  // This undo covers the whole step, so the undos of the steps inside it are not needed once it's done.
  output = await call(step, createScope({ ...scope, [undoList]: [] }), label);
  return output;
}
