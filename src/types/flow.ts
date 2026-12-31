import type { NoPlugins, OptionsWith, Plugins } from './plugin.ts';
import type { FlowScope, Scope } from './step.ts';

/** An async function. Call it with its input, or let another flow `run` it as a step. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;
}

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'signal' | 'path' | 'hooks'>> & {
  readonly context: Context;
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
