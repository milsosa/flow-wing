import type { defaults } from '../internal/options.ts';
import type { undoList, UndoList } from '../internal/undo.ts';
import type { Hooks } from './hooks.ts';
import type { StepOptions } from './options.ts';

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, scope: Scope<Context>) => Out;

/** What the function of a flow receives next to its input. Declare the context here, if the flow has one. */
export interface FlowScope<Context = unknown> extends Scope<Context> {
  /**
   * Calls a step, and gives it the context and the signal.
   * @example const user = await run(loadUser, id)
   */
  readonly run: Run<Context>;
}

/** Calls a step. The options come after the input, which can be left out for a step that needs none. */
export interface Run<Context> {
  <Out>(step: Step<undefined, Out, Context>): Promise<Awaited<Out>>;
  <In, Out>(step: Step<In, Out, Context>, input: In, options?: StepOptions): Promise<Awaited<Out>>;
}

/** Undoes a step. It gets the step's input, and its output as `scope.output`, which is undefined if the step failed. */
export type Undo<In, Out, Context = unknown> = (
  input: In,
  scope: Scope<Context> & { readonly output: Out | undefined },
) => unknown;

/** What every step receives next to its input. */
export interface Scope<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /**
   * Aborted when the step takes longer than its `timeout`, when the caller cancels the run, when another item of `each` fails,
   * or when the flow that called this step ends.
   */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Told about every step, given by the caller. One, or several. */
  readonly hooks?: Hooks | readonly Hooks[] | undefined;
  /** Options of the steps that don't set their own. Internal. */
  readonly [defaults]?: StepOptions | undefined;
  /** Collects how to undo the steps that ran, for the step around them. Internal. */
  readonly [undoList]?: UndoList;
}
