import type { NoPlugins, OptionsWith, Plugins } from './plugin.ts';
import type { ShutdownOptions } from '../internal/open-runs.ts';
import type { StepInfo } from './hooks.ts';
import type { FlowScope, Scope } from './step.ts';

/** An async function. Call it with its input, or let another flow `run` it as a step. */
export interface Flow<In, Out, Context = unknown, Meta = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;
  /** What the flow was given as `meta`. Running it makes no use of this. */
  readonly meta: Meta;
}

/** Facts about a flow for those who offer it to others, such as a list of tools. They decide what it has to hold. */
export interface MetaOption<Meta> {
  readonly meta?: Meta;
}

/** A step that a journal records. Every one in a run has a name and a position of its own, which stay the same after a crash. */
export interface JournalStep {
  /** Where the step sits, such as `order > pay`. A step that a flow calls more than once is numbered: `order > pay #2`. */
  readonly name: string;
  /**
   * Which call it is, counted inside each flow: `1.2.3` is the third call in the second step of the run's flow. A journal that
   * finds another name at a position than before knows that the code has changed since the run started.
   */
  readonly position: string;
  /** `undo` when the step is undoing another one. */
  readonly kind: StepInfo['kind'];
}

/**
 * Remembers what the steps of one run did, so that the run can carry on after a crash. A flow isn't recorded, only the steps in it.
 * The flow runs again from its start, and a recorded step gives back its output, or fails as it did. So the run also knows
 * again which steps to undo.
 *
 * A crash can come between the work and the record, so each step has to be safe to repeat. And a flow has to call its steps in the
 * same order when it runs again. Put steps that depend on each other into a flow of their own before running several at once.
 * @example const journal: Journal = { record: ({ name }, work) => DBOS.runStep(work, { name }) };
 */
export interface Journal {
  /**
   * Does the work and saves what it returns, or returns what was saved for this step before. `work` also returns normally when
   * the step failed, with the failure as plain data, so a platform has no reason to try it again. If it calls `work` again because
   * saving failed, the step doesn't run twice.
   */
  record(step: JournalStep, work: () => Promise<unknown>): Promise<unknown>;
}

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'id' | 'signal' | 'path' | 'hooks'>> & {
  readonly context: Context;
  /** Remembers what every step did, so that the run can carry on after a crash. Given by the platform that it runs on. */
  readonly journal?: Journal;
};

/** The options can only be left out when the flow declares no context. */
type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];

/** The type of `flow`, with the options that plugins add. `NoInfer`, or a flow without `meta` would claim to have what its caller needs. */
export interface MakeFlow<Given extends Plugins = NoPlugins> {
  <Out, In = void, Context = unknown, const Meta = undefined>(
    name: string,
    fn: (input: In, scope: FlowScope<Context, Given>) => Out,
    options?: OptionsWith<Given, In> & MetaOption<Meta>,
  ): Flow<In, Awaited<Out>, Context, NoInfer<Meta>>;
}

/** What `createFlow` returns: a `flow` for one app, which also knows the runs that are still going on. */
export interface AppFlow<Given extends Plugins = NoPlugins> extends MakeFlow<Given> {
  /**
   * Stops the app without leaving work half done. New runs fail from now on, and open ones get `timeout` to end, 5 seconds by default.
   * Then the rest is cancelled, which undoes it, and this resolves when that is done. A run with a journal is left as it is,
   * because it can carry on when the app starts again.
   * @example process.once('SIGTERM', () => flow.shutdown().then(() => process.exit()))
   */
  readonly shutdown: (options?: ShutdownOptions) => Promise<void>;
}
