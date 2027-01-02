import { FlowError } from './errors.ts';
import { combineHooks } from './internal/hooks.ts';
import type { Watcher } from './internal/hooks.ts';
import { runIdOf } from './internal/journal.ts';
import { isInSavedRun, markOf } from './internal/marks.ts';
import { OpenRuns } from './internal/open-runs.ts';
import type { ShutdownOptions } from './internal/open-runs.ts';
import type { Flow, Journal, RunArgs, RunOptions } from './types/flow.ts';
import type { Hook } from './types/hooks.ts';

/** What a runner does for every run. */
export interface RunnerOptions {
  /** Told about every run, together with the hooks that one run is given. */
  readonly hooks?: Hook | readonly Hook[];
  /** Gives each run its journal, by the id of the run, so every run needs an `id` unless it brings a journal of its own. */
  readonly journal?: (id: string) => Journal;
}

/** Runs the flows of an app. */
export interface Runner {
  /**
   * Runs a flow, with the same options as calling it. A run without an `id` gets a random one, or its journal's `id`; a runner
   * with a `journal` needs an `id`.
   */
  run<Out>(flow: Flow<void, Out>): Promise<Out>;
  run<In, Out, Context>(flow: Flow<In, Out, Context>, input: In, ...options: RunArgs<Context>): Promise<Out>;
  /**
   * Lets hooks join a run that has started already, such as for a visitor who comes back to a page that shows its progress. They are
   * told what happens from now on, also how the steps end that are running now. Returns a function that makes them leave, or
   * `undefined` when no run with this id is open.
   */
  watch(id: string, hooks: Watcher): (() => void) | undefined;
  /**
   * Stops the app without leaving work half done. New runs fail from now on, and open ones get `timeout` to end, 5 seconds by default.
   * Then the rest is cancelled, which undoes it, and this resolves when that is done. A run with a journal is left as it is,
   * because it can carry on when the app starts again.
   * @example process.once('SIGTERM', () => runner.shutdown().then(() => process.exit()))
   */
  shutdown(options?: ShutdownOptions): Promise<void>;
}

/**
 * Makes what runs the flows of your app. It watches and saves every run in the same way, and can stop them all. One per app.
 *
 * A flow says what to do and a runner says how your app runs it, so a flow needs no change to run in a test or on another platform.
 * @example
 * export const runner = createRunner({ hooks: logTo(console) });
 *
 * await runner.run(placeOrder, order, { context: { db } });
 */
export function createRunner({ hooks, journal: journalOf }: RunnerOptions = {}): Runner {
  const openRuns = new OpenRuns();
  function run<Out>(flow: Flow<void, Out>): Promise<Out>;
  function run<In, Out, Context>(flow: Flow<In, Out, Context>, input: In, ...options: RunArgs<Context>): Promise<Out>;
  async function run<In, Out>(
    flow: Flow<In | undefined, Out>,
    input?: In,
    options: Partial<RunOptions<unknown>> = {},
  ): Promise<Out> {
    const { signal, path = [] } = options;
    /** A step runs this flow by hand. */
    const isPartOfRun = path.length > 0;
    const flowPath = [...path, flow.name];
    // Then it isn't saved on its own, because that step is.
    const journal = journalForRun(options, journalOf, isPartOfRun, flowPath);
    const id = runIdOf({ id: options.id, journal }, flowPath);
    const canCarryOn = journal !== undefined || markOf(options, isInSavedRun) === true;
    return openRuns.track(flow.name, { id, signal, isPartOfRun, canCarryOn }, (signal, watching) =>
      flow(input, { ...options, id, journal, hooks: combineHooks(options.hooks, hooks, watching), signal }),
    );
  }
  return {
    run,
    watch: (id, watcher) => openRuns.watch(id, watcher),
    shutdown: (options) => openRuns.shutdown(options),
  };
}

function journalForRun(
  options: Partial<RunOptions<unknown>>,
  journalOf: RunnerOptions['journal'],
  isPartOfRun: boolean,
  flowPath: readonly string[],
): Journal | undefined {
  if (options.journal) return options.journal;
  if (isPartOfRun || !journalOf) return undefined;
  if (!options.id) {
    const message = 'a runner with a journal needs an id for each run, such as the id of the order';
    throw new FlowError(flowPath, new TypeError(message));
  }
  return journalOf(options.id);
}
