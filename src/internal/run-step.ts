import { isFrom, toFlowError, withUndoErrors } from '../errors.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { Scope, Step } from '../types/step.ts';
import { isSelfStopping } from './self-stopping.ts';
import { InnerSteps } from './inner-steps.ts';
import { tellHooks } from './hooks.ts';
import { callThroughLayer, isLayered } from './layer.ts';
import { handOver, rollBack, undoList } from './undo.ts';
import type { UndoList } from './undo.ts';
import { untilAborted } from './until-aborted.ts';

/** How a step is called, next to its input. */
export interface StepCall {
  /** Its name in paths. Without one it runs as a part of its parent, not as a step of its own. */
  readonly label: string;
  readonly kind?: StepInfo['kind'];
  /** Whether `asResult` turns its failure into a value. */
  readonly handled?: boolean;
}

/** Runs one step as a child of `parent`, and records where it failed if it throws. */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  call: StepCall,
): Promise<Awaited<Out>> {
  if (isLayered(step)) return callThroughLayer(step, input, parent, call);
  const { label, kind = 'step', handled = false } = call;
  if (!label) return execute(step, input, parent);

  const path = [...parent.path, label];
  const info: StepInfo = { name: label, path, kind, input, signal: parent.signal };
  return tellHooks(info, parent.hooks, handled, () => execute(step, input, { ...parent, path }));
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
      output = await untilAborted(call(), signal, innerSteps);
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
  function run<Out>(step: Step<void, Out, Context>): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In, Out, Context>, input: In): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In | undefined, Out, Context>, input?: In) {
    // `wrap` runs its own step this way, as a part of the step around it.
    const label = step.name || (isSelfStopping(step) ? '' : 'step');
    return innerSteps.start((signal) => callStep(step, input, { ...scope, signal }, { label }));
  }
  const scope: Scope<Context> = { ...settings, run };
  return scope;
}
