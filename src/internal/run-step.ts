import { toFlowError } from '../errors.ts';
import type { Scope, Step } from '../types/step.ts';

/** Runs one step as a child of `parent`, and records where it failed if it throws. */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  label = step.name,
): Promise<Awaited<Out>> {
  // A function without a name runs as a part of its parent, not as a step of its own.
  const path = label ? [...parent.path, label] : parent.path;
  try {
    return await step(input, createScope({ ...parent, path }));
  } catch (cause) {
    throw toFlowError(cause, path);
  }
}

/** Makes what a step receives next to its input. */
export function createScope<Context>(settings: Omit<Scope<Context>, 'run'>): Scope<Context> {
  const scope: Scope<Context> = { ...settings, run: (step, input) => callStep(step, input, scope) };
  return scope;
}
