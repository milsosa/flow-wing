import { isFrom, toFlowError, withUndoErrors } from '../errors.ts';
import type { Scope, Step } from '../types/step.ts';
import { InnerSteps } from './inner-steps.ts';
import { isSelfStopping } from './self-stopping.ts';
import { handOver, rollBack, undoList } from './undo.ts';
import type { UndoList } from './undo.ts';
import { untilAborted } from './until-aborted.ts';

/**
 * Runs one step as a child of `parent` until it ends or is cancelled, and then ends the steps that it started.
 * If it throws, this undoes what had finished inside it, and records where it failed.
 */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  label = step.name,
): Promise<Awaited<Out>> {
  // A function without a name runs as a part of its parent, not as a step of its own.
  const path = label ? [...parent.path, label] : parent.path;
  const { signal } = parent;
  const innerSteps = new InnerSteps(signal);
  const undos: UndoList = [];
  try {
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const call = async () => step(input, createScope({ ...parent, path, [undoList]: undos }, innerSteps));
    let output: Awaited<Out>;
    if (isSelfStopping(step)) {
      output = await call();
    } else {
      output = await untilAborted(call(), signal, innerSteps);
      signal.throwIfAborted();
      await innerSteps.endUnneeded();
    }
    handOver(undos, parent[undoList]);
    return output;
  } catch (cause) {
    await innerSteps.end(cause);
    // An error after a cancel is only a result of it, unless a step recorded it.
    const reason = signal.aborted && !isFrom(cause, path) ? signal.reason : cause;
    throw await rollBack(undos, withUndoErrors(toFlowError(reason, path), innerSteps.undoErrors), path);
  }
}

/** Makes what a step receives next to its input. The steps it calls with `run` become its `innerSteps`. */
export function createScope<Context>(
  settings: Omit<Scope<Context>, 'run'>,
  innerSteps = new InnerSteps(settings.signal),
): Scope<Context> {
  const scope: Scope<Context> = {
    ...settings,
    run: (step, input) => innerSteps.start((signal) => callStep(step, input, { ...scope, signal })),
  };
  return scope;
}
