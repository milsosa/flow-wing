import { isFrom, toFlowError, withUndoErrors } from '../errors.ts';
import type { Scope, Step } from '../types/step.ts';
import { InnerSteps } from './inner-steps.ts';
import { isSelfStopping } from './self-stopping.ts';
import { untilAborted } from './until-aborted.ts';

/**
 * Runs one step as a child of `parent` until it ends or is cancelled, and then ends the steps that it started.
 * It records where the step failed if it throws.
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
  try {
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const call = async () => step(input, createScope({ ...parent, path }, innerSteps));
    if (isSelfStopping(step)) return await call();

    const output = await untilAborted(call(), signal, innerSteps);
    signal.throwIfAborted();
    await innerSteps.endUnneeded();
    return output;
  } catch (cause) {
    await innerSteps.end(cause);
    // An error after a cancel is only a result of it, unless a step recorded it.
    const reason = signal.aborted && !isFrom(cause, path) ? signal.reason : cause;
    throw withUndoErrors(toFlowError(reason, path), innerSteps.undoErrors);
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
