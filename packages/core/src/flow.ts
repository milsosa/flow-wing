import { makeGroup } from './internal/group.ts';
import { withCanceller } from './internal/cancel.ts';
import { withInnerSteps } from './internal/inner-steps.ts';
import type { StartStep } from './internal/inner-steps.ts';
import { checkOptions } from './internal/options.ts';
import { isInSavedRun, journalPlace, mark, markOf, plugins, stepDefaults } from './internal/marks.ts';
import { sortPlugins } from './internal/plugins.ts';
import type { PluginList } from './internal/plugins.ts';
import { callStep } from './internal/run-step.ts';
import { runIdOf, startJournal, stepNameIn } from './internal/journal.ts';
import { spareTheStack } from './internal/depth.ts';
import type { Flow, MakeFlow, MetaOption, RunOptions } from './types/flow.ts';
import type { FlowDefaults, StepOptions } from './types/options.ts';
import type { NoPlugins, Plugins } from './types/plugin.ts';
import type { FlowScope, Run, Scope, Step } from './types/step.ts';

/**
 * Makes a flow from an async function, which calls its steps with `run`. A flow is an async function too: call it with its
 * input. Everything else in it is ordinary code, and a flow can be a step of another flow.
 *
 * Options such as `timeout` count for the flow as a whole, wherever it is called.
 *
 * A flow can call itself with `run`, such as for each folder in a folder. It fails when more than 1000 steps are inside each other.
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
export function flow<Out, In = void, Context = unknown, const Meta = undefined>(
  name: string,
  fn: (input: In, scope: FlowScope<Context>) => Out,
  options?: StepOptions & MetaOption<Meta>,
): Flow<In, Awaited<Out>, Context, NoInfer<Meta>> {
  return makeFlow(undefined, name, fn, options);
}

/**
 * Makes a `flow` for your app, with options that count for every step in its flows, unless a step sets its own. One per app,
 * or one for each part that needs others, such as web requests and nightly jobs.
 *
 * `timeout` and `retry` count for each function called with `run`, each item of `each` and each undo, and not for a flow as a
 * whole.
 * @example
 * export const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } });
 *
 * await run(chargeCard, order, { retry: false }); // not safe to repeat
 */
export function createFlow<Given extends Plugins = NoPlugins>(app: FlowDefaults<Given> = {}): MakeFlow<Given> {
  checkOptions(app);
  const setup = { ...app, plugins: sortPlugins(app.plugins) };
  return (name, fn, options) => makeFlow(setup, name, fn, options);
}

/** What `createFlow` was given. */
interface Setup extends StepOptions {
  readonly plugins: PluginList;
}

function makeFlow<In, Out, Context, Given extends Plugins, Meta>(
  setup: Setup | undefined,
  name: string,
  fn: (input: In, scope: FlowScope<Context, Given>) => Out,
  options: (StepOptions & MetaOption<Meta>) | undefined,
): Flow<In, Awaited<Out>, Context, Meta> {
  checkOptions(options);
  const startRun = async (input: In, runOptions: Partial<RunOptions<Context>> = {}): Promise<Awaited<Out>> => {
    const { signal = new AbortController().signal, path = [], journal } = runOptions;
    const id = runIdOf(runOptions, [...path, name]);
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = runOptions.context as Context;
    const place = startJournal(journal, { ...runOptions, id, path });
    const scope = mark<Scope<Context>>(
      { context, id, idempotencyKey: place.idempotencyKey, signal, path, hooks: runOptions.hooks },
      {
        [isInSavedRun]: journal !== undefined || markOf(runOptions, isInSavedRun),
        [journalPlace]: place,
        [plugins]: setup?.plugins,
      },
    );
    return withCanceller(scope, (runScope) => callStep(startRun, input, runScope, { label: name }));
  };
  const runAsStep = (input: In, outerScope: Scope<Context>) => {
    const scope = setup ? mark(outerScope, { [stepDefaults]: setup }) : outerScope;
    return withInnerSteps(scope, (startStep) =>
      spareTheStack(async () => fn(input, { ...scope, run: makeRun(startStep) })),
    );
  };
  const group = makeGroup(name, startRun, runAsStep, { options, plugins: setup?.plugins });
  // Left out only when its type is `undefined`: `Meta` is inferred from it.
  return Object.assign(group, { meta: options?.meta as Meta });
}

/** Makes the `run` that the function of a flow calls its steps with. */
function makeRun<Context, Given extends Plugins>(startStep: StartStep<Context>): Run<Context, Given> {
  function run<Out>(step: Step<undefined, Out, Context>): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In, Out, Context>, input: In, options?: StepOptions): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In | undefined, Out, Context>, input?: In, options?: StepOptions) {
    checkOptions(options);
    return startStep((scope) => callStep(step, input, scope, { label: stepNameIn(scope, step.name), options }));
  }
  return run;
}
