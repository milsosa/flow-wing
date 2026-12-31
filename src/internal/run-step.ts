import { whyItFailed } from '../errors.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope, Step } from '../types/step.ts';
import { bodyOf, isGroup, optionsOf } from './group.ts';
import { tellHooks } from './hooks.ts';
import { callThroughLayer, isLayered } from './layer.ts';
import { defaults, merged } from './options.ts';
import { runTries } from './run-tries.ts';
import { handOver, rollBack, undoList } from './undo.ts';
import type { UndoList } from './undo.ts';
import { untilAborted } from './until-aborted.ts';

/** How a step is called, next to its input. */
export interface StepCall {
  /** Its name in paths. */
  readonly label: string;
  readonly kind?: StepInfo['kind'];
  readonly options?: StepOptions | undefined;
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
  const { label, kind = 'step', handled = false, options } = call;

  const path = [...parent.path, label];
  const info: StepInfo = { name: label, path, kind, input, signal: parent.signal };
  const scope = { ...parent, path };
  return tellHooks(info, parent.hooks, handled, () =>
    runTries(merged(isGroup(step) ? optionsOf(step) : (scope[defaults] ?? {}), options), scope, (signal) =>
      execute(step, input, { ...scope, signal }),
    ),
  );
}

/** Runs a step until it ends or is cancelled. If it fails, this also undoes what had finished inside it. */
async function execute<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
): Promise<Awaited<Out>> {
  const { signal, path } = scope;
  const undos: UndoList = [];
  try {
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const call = async () => bodyOf(step)(input, { ...scope, [undoList]: undos });
    const output = await (isGroup(step) ? call() : untilAborted(call(), signal));
    signal.throwIfAborted();
    handOver(undos, scope[undoList]);
    return output;
  } catch (cause) {
    throw await rollBack(undos, whyItFailed(cause, signal, path), path);
  }
}
