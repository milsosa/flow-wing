import { group } from './internal/group.ts';
import { together } from './internal/hooks.ts';
import { withInnerSteps } from './internal/inner-steps.ts';
import type { Start } from './internal/inner-steps.ts';
import { checkOptions, defaults } from './internal/options.ts';
import { callStep } from './internal/run-step.ts';
import type { Flow, RunOptions } from './types/flow.ts';
import type { FlowDefaults, StepOptions } from './types/options.ts';
import type { FlowScope, Run, Scope, Step } from './types/step.ts';

/**
 * Makes a flow from an async function, which calls its steps with `run`. A flow is an async function too: call it with its
 * input. Everything else in it is ordinary code, and a flow can be a step of another flow.
 *
 * Options such as `timeout` count for the flow as a whole, wherever it is called.
 *
 * Only what is called with `run` shows in errors and hooks, is cancelled, and is undone. So put the work into steps.
 * @example
 * const signup = flow('signup', async (text: string, { run }: FlowScope<{ db: Db }>) => {
 *   const email = await run(parseEmail, text);
 *   return run(createUser, email);
 * });
 *
 * const user = await signup('jane@example.com', { context: { db } });
 */
export function flow<Out, In = void, Context = unknown>(
  name: string,
  fn: (input: In, scope: FlowScope<Context>) => Out,
  options?: StepOptions,
): Flow<In, Awaited<Out>, Context> {
  return makeFlow(undefined, name, fn, options);
}

/**
 * Makes a `flow` with options that count for every step in its flows, unless a step sets its own, and hooks that watch them. Once per app, or once for
 * each part that needs others, such as web requests and nightly jobs.
 *
 * `timeout` and `retry` count for each function called with `run`, each item of `each` and each undo, and not for a flow as a
 * whole. `hooks` are told about every run of these flows, together with the hooks that a run is given.
 * @example
 * export const flow = createFlow({ timeout: 2000, retry: { attempts: 3 }, hooks: logTo(console) });
 *
 * await run(chargeCard, order, { retry: false }); // not safe to repeat
 */
export function createFlow(app: FlowDefaults = {}): typeof flow {
  checkOptions(app);
  return (name, fn, options) => makeFlow(app, name, fn, options);
}

function makeFlow<In, Out, Context>(
  app: FlowDefaults | undefined,
  name: string,
  fn: (input: In, scope: FlowScope<Context>) => Out,
  options: StepOptions | undefined,
): Flow<In, Awaited<Out>, Context> {
  checkOptions(options);
  const start = (input: In, given: Partial<RunOptions<Context>> = {}): Promise<Awaited<Out>> => {
    const { signal = new AbortController().signal, path = [], hooks } = given;
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = given.context as Context;
    return callStep(start, input, { context, signal, path, hooks: together(hooks, app?.hooks) }, { label: name });
  };
  const run = (input: In, around: Scope<Context>) => {
    const scope = { ...around, hooks: together(around.hooks, app?.hooks), [defaults]: app ?? around[defaults] };
    return withInnerSteps(scope, async (startStep) => fn(input, { ...scope, run: runWith(startStep) }));
  };
  return group(name, start, run, options);
}

/** Makes the `run` that the function of a flow calls its steps with. */
function runWith<Context>(startStep: Start<Context>): Run<Context> {
  function run<Out>(step: Step<undefined, Out, Context>): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In, Out, Context>, input: In, options?: StepOptions): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In | undefined, Out, Context>, input?: In, options?: StepOptions) {
    checkOptions(options);
    return startStep(step, input, { label: step.name || 'step', options });
  }
  return run;
}
