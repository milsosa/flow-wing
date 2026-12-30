import { isFrom, toFlowError, withUndoErrors } from '../errors.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { Scope, Step } from '../types/step.ts';
import { isSelfStopping } from './self-stopping.ts';
import { InnerSteps } from './inner-steps.ts';
import { tellHooks } from './hooks.ts';
import type { RunInside } from './hooks.ts';
import { untilAborted } from './until-aborted.ts';

/**
 * Runs one step as a child of `parent`, tells the hooks, and records where it failed if it throws.
 * Without a label it runs as a part of its parent, not as a step of its own.
 */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  label = step.name,
  kind: StepInfo['kind'] = 'step',
): Promise<Awaited<Out>> {
  if (!label) return execute(step, input, parent);

  const path = [...parent.path, label];
  const info: StepInfo = { name: label, path, kind, input, signal: parent.signal };
  return tellHooks(info, parent.hooks, (runInside) => execute(step, input, { ...parent, path }, runInside));
}

const directly: RunInside = (call) => call();

/** Runs a step until it ends or is cancelled, and then ends the steps that it started. */
async function execute<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  settings: Scope<Context>,
  runInside: RunInside = directly,
): Promise<Awaited<Out>> {
  const { signal, path } = settings;
  const innerSteps = new InnerSteps(signal);
  try {
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const call = async () => step(input, createScope(settings, innerSteps));
    const running = runInside(call);
    if (isSelfStopping(step)) return await running;

    const output = await untilAborted(running, signal, innerSteps);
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
