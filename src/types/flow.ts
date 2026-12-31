import type { NoPlugins, OptionsWith, Plugins } from './plugin.ts';
import type { FlowScope, Scope } from './step.ts';

/** An async function. Call it with its input, or let another flow `run` it as a step. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;
}

/**
 * Does the work of a step and saves its output under `name`, or gives back what was saved under that name before. A flow isn't
 * saved, only the steps in it. A crash can come between the work and the saving, so each step has to be safe to repeat.
 *
 * A step that a flow calls more than once is numbered: `pay > charge`, then `pay > charge #2`. So a flow has to call its steps in
 * the same order when it runs again. Put steps that depend on each other into a flow of their own before running several at once.
 * @example const saveWith: SaveWith = (name, work) => DBOS.runStep(work, { name });
 */
export type SaveWith = (name: string, work: () => Promise<unknown>) => Promise<unknown>;

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'id' | 'signal' | 'path' | 'hooks'>> & {
  readonly context: Context;
  /** Saves the output of every step, so that the run can carry on after a crash. Given by the platform that it runs on. */
  readonly saveWith?: SaveWith;
};

/** The options can only be left out when the flow declares no context. */
type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];

/** The type of `flow`, with the options that plugins add. */
export type MakeFlow<Given extends Plugins = NoPlugins> = <Out, In = void, Context = unknown>(
  name: string,
  fn: (input: In, scope: FlowScope<Context, Given>) => Out,
  options?: OptionsWith<Given, In>,
) => Flow<In, Awaited<Out>, Context>;
