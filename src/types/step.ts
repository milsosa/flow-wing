import type { undoList, UndoList } from '../internal/undo.ts';
import type { Hooks } from './hooks.ts';
import type { StepOptions } from './options.ts';

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, scope: Scope<Context>) => Out;

/** What the function of a flow receives next to its input. Declare the context here, if the flow has one. */
export type FlowScope<Context = unknown> = Scope<Context>;

/** Calls a step. The options come after the input, which can be left out for a step that needs none. */
export interface Run<Context> {
  <Out>(step: Step<void, Out, Context>): Promise<Awaited<Out>>;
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
   * Aborted when the caller cancels the run, when a sibling step in `all`/`each` fails, or when the step that
   * started this one ends.
   */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Told about every step, given by the caller. One, or several. */
  readonly hooks?: Hooks | readonly Hooks[] | undefined;
  /**
   * Calls another step from inside this one, keeping the context, signal and path.
   * @example flow<User>().pipe((user, { run }) => run(user.isPro ? proSetup : freeSetup, user))
   */
  readonly run: Run<Context>;
  /** Collects how to undo the steps that ran, for the step around them. Internal. */
  readonly [undoList]?: UndoList;
}
