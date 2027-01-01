import { toFlowError } from '../errors.ts';
import type { StepInfo, StepReplay } from '../types/hooks.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope, Step } from '../types/step.ts';
import { stepFunctionOf, isGroup, ownSettingsOf } from './group.ts';
import { runWithHooks, tellReplay } from './hooks.ts';
import { callWrapped, isWrapped } from './wrap-step.ts';
import { stepDefaults, mergeOptions } from './options.ts';
import { canRunInside, runInsidePlugins, plugins } from './plugins.ts';
import { runTries } from './run-tries.ts';
import { runWithJournal, journalPlace, nextPlace } from './journal.ts';
import type { JournalPlace } from './journal.ts';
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
  /** Its place in the journal, for an undo: it is given when its step starts, because steps end in any order. */
  readonly place?: JournalPlace | undefined;
}

/** Runs one step as a child of `parent`, and records where it failed if it throws. */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  call: StepCall,
): Promise<Awaited<Out>> {
  if (isWrapped(step)) return callWrapped(step, input, parent, call);
  const { label, kind = 'step', handled = false, place = nextPlace(parent, label) } = call;
  const path = [...parent.path, label];
  const settings = ownSettingsOf(step);
  if (settings.plugins && !canRunInside(settings.plugins, parent[plugins])) {
    throw toFlowError(new TypeError('this flow was made with other plugins than the flow around it'), path);
  }
  const { idempotencyKey } = place;
  const info: StepInfo = { name: label, path, kind, id: parent.id, idempotencyKey, input, signal: parent.signal };
  const options = mergeOptions(isGroup(step) ? settings.options : parent[stepDefaults], call.options);

  // From the outside in. Each layer can change the scope for the ones inside it.
  const layers: Layer<Awaited<Out>, Context>[] = [
    // A flow isn't recorded, only what it calls: a crash can come in the middle of it.
    (scope, runInner) => {
      if (!isGroup(step)) {
        const onReplay = (result: StepReplay) => tellReplay(info, scope.hooks, result);
        return runWithJournal(place, scope, kind, () => runInner(scope), onReplay);
      }
      place.journal?.throwIfFailed();
      return runInner(scope);
    },
    (scope, runInner) => runInsidePlugins({ method: 'run', info, options }, scope, runInner),
    (scope, runInner) =>
      runWithHooks({ ...info, signal: scope.signal }, scope.hooks, handled, (tellRetry) =>
        runTries(options.retry, scope, tellRetry, () => runInner(scope)),
      ),
    (scope, runInner) => runInsidePlugins({ method: 'attempt', info, options }, scope, runInner),
    (scope, runInner) => runWithTimeout(options.timeout, scope, runInner),
  ];
  const run = layers.reduceRight<RunInScope<Awaited<Out>, Context>>(
    (runInner, layer) => (scope) => layer(scope, runInner),
    (scope) => callFunction(step, input, scope),
  );
  return run({ ...parent, path, idempotencyKey, [journalPlace]: place });
}

type RunInScope<Out, Context> = (scope: Scope<Context>) => Promise<Out>;
/** Goes around a step, such as its tries. `runInner` runs the layers inside this one, and then the step. */
type Layer<Out, Context> = (scope: Scope<Context>, runInner: RunInScope<Out, Context>) => Promise<Out>;

const runWithTimeout = <Out, Context>(
  timeout: StepOptions['timeout'],
  scope: Scope<Context>,
  runInner: RunInScope<Out, Context>,
): Promise<Out> =>
  withTimeLimit(timeout, scope, (limitedScope) =>
    runInner({ ...limitedScope, [waitForAbandonedWork]: timeout || scope[waitForAbandonedWork] }),
  );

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
