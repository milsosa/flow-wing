import { toFlowError } from '../errors.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope, Step } from '../types/step.ts';
import { stepFunctionOf, isGroup, ownSettingsOf } from './group.ts';
import { runWithHooks } from './hooks.ts';
import { callWrapped, isWrapped } from './wrap-step.ts';
import { stepDefaults, mergeOptions } from './options.ts';
import { canRunInside, runInsidePlugins, plugins } from './plugins.ts';
import { runTries } from './run-tries.ts';
import { runWithSaving, savePoint, nextSavePoint } from './saving.ts';
import type { SavePoint } from './saving.ts';
import { withTimeLimit } from './timers.ts';
import { undoOnFailure } from './undo.ts';
import { untilAborted } from './until-aborted.ts';
import { waitForAbandonedWork, workReporter } from './track-work.ts';

/** How a step is called, next to its input. */
export interface StepCall {
  /** Its name in paths. */
  readonly label: string;
  readonly kind?: StepInfo['kind'];
  readonly options?: StepOptions | undefined;
  /** Whether `asResult` turns its failure into a value. */
  readonly handled?: boolean;
  /** How it is saved, for an undo: its name is given when its step starts, because steps end in any order. */
  readonly savedAs?: SavePoint | undefined;
}

/** Runs one step as a child of `parent`, and records where it failed if it throws. */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  call: StepCall,
): Promise<Awaited<Out>> {
  if (isWrapped(step)) return callWrapped(step, input, parent, call);
  const { label, kind = 'step', handled = false, savedAs = nextSavePoint(parent, label) } = call;
  const path = [...parent.path, label];
  const settings = ownSettingsOf(step);
  if (settings.plugins && !canRunInside(settings.plugins, parent[plugins])) {
    throw toFlowError(new TypeError('this flow was made with other plugins than the flow around it'), path);
  }
  const info: StepInfo = { name: label, path, kind, id: parent.id, input, signal: parent.signal };
  const options = mergeOptions(isGroup(step) ? settings.options : parent[stepDefaults], call.options);

  const scope = { ...parent, path, [savePoint]: savedAs };
  // The whole order, from the outside in: saving, plugins, hooks, tries, plugins for each try, the time limit, and the step.
  const run = () =>
    runInsidePlugins({ method: 'run', info, options }, scope, (stepScope) =>
      runWithHooks({ ...info, signal: stepScope.signal }, stepScope.hooks, handled, () =>
        runTries(options.retry, stepScope, () =>
          runInsidePlugins({ method: 'attempt', info, options }, stepScope, (tryScope) =>
            withTimeLimit(options.timeout, tryScope.signal, (signal) =>
              callFunction(step, input, {
                ...tryScope,
                signal,
                [waitForAbandonedWork]: options.timeout || tryScope[waitForAbandonedWork],
              }),
            ),
          ),
        ),
      ),
    );
  // A flow isn't saved, only what it calls: a crash can come in the middle of it.
  return isGroup(step) ? run() : runWithSaving(scope, run);
}

/** Runs a step until it ends or is cancelled. */
const callFunction = <In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
): Promise<Awaited<Out>> =>
  undoOnFailure(scope, async (innerScope): Promise<Awaited<Out>> => {
    const { signal, [workReporter]: reportWork } = scope;
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const running = (async () => stepFunctionOf(step)(input, innerScope))();
    reportWork?.(running, scope);
    return await (isGroup(step) ? running : untilAborted(running, signal));
  });
