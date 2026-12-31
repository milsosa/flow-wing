import { isFrom, toFlowError, withUndoErrors } from '../errors.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { Scope, Step } from '../types/step.ts';
import { isSelfStopping } from './self-stopping.ts';
import { InnerSteps } from './inner-steps.ts';
import { tellHooks } from './hooks.ts';
import { handOver, rollBack, undoList } from './undo.ts';
import type { UndoList } from './undo.ts';
import { runningCalls } from './locked.ts';
import { untilAborted } from './until-aborted.ts';

/**
 * Runs one step as a child of `parent`, through the engine if there is one, and records where it failed if it throws.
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
  const run = (scope: Scope<Context>) => tellHooks(info, scope.hooks, () => execute(step, input, { ...scope, path }));
  // A run that was cancelled before it began did nothing, so an engine must not save it as the end of the run.
  const neverBegan = parent.path.length === 0 && parent.signal.aborted;
  if (!parent.engine || neverBegan) return run(parent);

  const undos: UndoList = [];
  try {
    const output = await parent.engine.run(info, () => run({ ...parent, [undoList]: undos }));
    handOver(undos, parent[undoList]);
    // The engine may return an output that it saved earlier, and has to give back what the step returned.
    return output as Awaited<Out>;
  } catch (cause) {
    throw await rollBack(undos, cause, path);
  }
}

/**
 * Runs a step until it ends or is cancelled, and then ends the steps that it started.
 * If it fails, this also undoes what had finished inside it.
 */
async function execute<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  settings: Scope<Context>,
): Promise<Awaited<Out>> {
  const { signal, path } = settings;
  const innerSteps = new InnerSteps(signal);
  const undos: UndoList = [];
  try {
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const call = async () => step(input, createScope({ ...settings, [undoList]: undos }, innerSteps));
    let output: Awaited<Out>;
    if (isSelfStopping(step)) {
      output = await call();
    } else {
      const running = call();
      settings[runningCalls]?.add(running);
      output = await untilAborted(running, signal, innerSteps);
      signal.throwIfAborted();
      await innerSteps.endUnneeded();
    }
    handOver(undos, settings[undoList]);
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
