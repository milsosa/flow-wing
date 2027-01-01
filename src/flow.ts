import { makeGroup } from './internal/group.ts';
import { combineHooks } from './internal/hooks.ts';
import { withInnerSteps } from './internal/inner-steps.ts';
import type { StartStep } from './internal/inner-steps.ts';
import { OpenRuns, trackRun } from './internal/open-runs.ts';
import type { ShutdownOptions } from './internal/open-runs.ts';
import { checkOptions, stepDefaults } from './internal/options.ts';
import { sortPlugins, plugins } from './internal/plugins.ts';
import type { PluginList } from './internal/plugins.ts';
import { callStep } from './internal/run-step.ts';
import type { Hooks } from './types/hooks.ts';
import { journalPlace, startJournal } from './internal/journal.ts';
import type { AppFlow, Flow, MakeFlow, MetaOption, RunOptions } from './types/flow.ts';
import type { FlowDefaults, StepOptions } from './types/options.ts';
import type { NoPlugins, Plugins } from './types/plugin.ts';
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
 * export const flow = createFlow({ timeout: 2000, retry: { attempts: 3 }, hooks: logTo(console) });
 *
 * await run(chargeCard, order, { retry: false }); // not safe to repeat
 */
export function createFlow<Given extends Plugins = NoPlugins>(app: FlowDefaults<Given> = {}): AppFlow<Given> {
  checkOptions(app);
  const openRuns = new OpenRuns();
  const setup = { ...app, plugins: sortPlugins(app.plugins), openRuns };
  const makeAppFlow: MakeFlow<Given> = (name, fn, options) => makeFlow(setup, name, fn, options);
  return Object.assign(makeAppFlow, { shutdown: (options?: ShutdownOptions) => openRuns.shutdown(options) });
}

/** What `createFlow` was given. */
interface Setup extends StepOptions {
  readonly hooks?: Hooks | readonly Hooks[];
  readonly plugins: PluginList;
  readonly openRuns: OpenRuns;
}

function makeFlow<In, Out, Context, Given extends Plugins, Meta>(
  setup: Setup | undefined,
  name: string,
  fn: (input: In, scope: FlowScope<Context, Given>) => Out,
  options: (StepOptions & MetaOption<Meta>) | undefined,
): Flow<In, Awaited<Out>, Context, Meta> {
  checkOptions(options);
  const startRun = (input: In, runOptions: Partial<RunOptions<Context>> = {}): Promise<Awaited<Out>> => {
    const { path = [], id, journal } = runOptions;
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = runOptions.context as Context;
    const hooks = combineHooks(runOptions.hooks, setup?.hooks);
    const scope = { context, id, path, hooks, [plugins]: setup?.plugins };
    const place = startJournal(journal, path);
    const start = (signal: AbortSignal) =>
      callStep(startRun, input, { ...scope, signal, [journalPlace]: place }, { label: name });
    return trackRun(setup?.openRuns, name, { signal: runOptions.signal, path, hasJournal: place !== undefined }, start);
  };
  const runAsStep = (input: In, outerScope: Scope<Context>) => {
    const scope = {
      ...outerScope,
      hooks: combineHooks(outerScope.hooks, setup?.hooks),
      [stepDefaults]: setup ?? outerScope[stepDefaults],
    };
    return withInnerSteps(scope, async (startStep) => fn(input, { ...scope, run: makeRun(scope, startStep) }));
  };
  const group = makeGroup(name, startRun, runAsStep, { options, plugins: setup?.plugins });
  // Left out only when its type is `undefined`: `Meta` is inferred from it.
  return Object.assign(group, { meta: options?.meta as Meta });
}

/** Makes the `run` that the function of a flow calls its steps with. */
function makeRun<Context, Given extends Plugins>(scope: Scope<Context>, startStep: StartStep): Run<Context, Given> {
  function run<Out>(step: Step<undefined, Out, Context>): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In, Out, Context>, input: In, options?: StepOptions): Promise<Awaited<Out>>;
  function run<In, Out>(step: Step<In | undefined, Out, Context>, input?: In, options?: StepOptions) {
    checkOptions(options);
    return startStep((signal) => callStep(step, input, { ...scope, signal }, { label: step.name || 'step', options }));
  }
  return run;
}
