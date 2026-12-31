import { toFlowError } from '../errors.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope, Step } from '../types/step.ts';
import { bodyOf, isGroup, madeWithOf } from './group.ts';
import { tellHooks } from './hooks.ts';
import { callThroughLayer, isLayered } from './layer.ts';
import { defaults, merged } from './options.ts';
import { fits, insidePlugins, plugins } from './plugins.ts';
import { runTries } from './run-tries.ts';
import { withTimeLimit } from './timers.ts';
import { withUndos } from './undo.ts';
import { untilAborted } from './until-aborted.ts';
import { work } from './work.ts';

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
  const { label, kind = 'step', handled = false } = call;
  const path = [...parent.path, label];
  const own = madeWithOf(step);
  if (own.plugins && !fits(own.plugins, parent[plugins])) {
    throw toFlowError(new TypeError('this flow was made with other plugins than the flow around it'), path);
  }
  const info: StepInfo = { name: label, path, kind, input, signal: parent.signal };
  const options = merged(isGroup(step) ? own.options : parent[defaults], call.options);

  // The whole order, from the outside in: plugins, hooks, tries, plugins for each try, the time limit, and the step.
  return insidePlugins({ part: 'run', info, options }, { ...parent, path }, (scope) =>
    tellHooks({ ...info, signal: scope.signal }, scope.hooks, handled, () =>
      runTries(options.retry, scope, () =>
        insidePlugins({ part: 'attempt', info, options }, scope, (once) =>
          withTimeLimit(options.timeout, once.signal, (signal) => execute(step, input, { ...once, signal })),
        ),
      ),
    ),
  );
}

/** Runs a step until it ends or is cancelled. */
const execute = <In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
): Promise<Awaited<Out>> =>
  withUndos(scope, async (inner): Promise<Awaited<Out>> => {
    const { signal, [work]: track } = scope;
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const running = (async () => bodyOf(step)(input, inner))();
    track?.(running);
    const output = await (isGroup(step) ? running : untilAborted(running, signal));
    signal.throwIfAborted();
    return output;
  });
