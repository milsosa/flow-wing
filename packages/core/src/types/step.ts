import type { Marks } from '../internal/marks.ts';
import type { Hook } from './hooks.ts';
import type { NoPlugins, OptionsWith, Plugins } from './plugin.ts';

declare const givenPlugins: unique symbol;

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, scope: Scope<Context>) => Out;

/**
 * What the function of a flow receives next to its input. Declare the context here, if the flow has one.
 * With plugins, name them too, for the types of their options: `FlowScope<{ db: Db }, typeof plugins>`.
 */
export interface FlowScope<Context = unknown, Given extends Plugins = NoPlugins> extends Scope<Context> {
  /**
   * Calls a step, and gives it the context and the signal.
   * @example const user = await run(loadUser, id)
   */
  readonly run: Run<Context, Given>;
  /** Only a type, and never there: without it, a flow could name plugins that it wasn't made with, and run without its lock. */
  readonly [givenPlugins]?: Given;
}

/** Calls a step. The options come after the input, which can be left out for a step that needs none. */
export interface Run<Context, Given extends Plugins = NoPlugins> {
  <Out>(step: Step<undefined, Out, Context>): Promise<Awaited<Out>>;
  <In, Out>(step: Step<In, Out, Context>, input: In, options?: OptionsWith<Given, In>): Promise<Awaited<Out>>;
}

/** Undoes a step. It gets the step's input, and what it needs to know about that call of the step in its scope. */
export type Undo<In, Out, Context = unknown> = (input: In, scope: UndoScope<Out, Context>) => unknown;

/** What an undo receives next to the input of its step. */
export interface UndoScope<Out = unknown, Context = unknown> extends Scope<Context> {
  /** What the step returned. Undefined if it failed or was cut short. */
  readonly output: Out | undefined;
  /**
   * The `idempotencyKey` that the step got, also if it failed. It tells a service which call to undo. The undo's own
   * `idempotencyKey` is another one, because a refund is not the same request as its charge.
   * @example body: JSON.stringify({ chargeKey: stepIdempotencyKey })
   */
  readonly stepIdempotencyKey: string;
}

/** What every step receives next to its input. */
export interface Scope<Context = unknown> extends Marks {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /**
   * Aborted when the step takes longer than its `timeout`, when the caller cancels the run, when another item of `each` fails,
   * or when the flow that called this step ends.
   */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** The id of this run. Random, unless the caller gave one. */
  readonly id: string;
  /**
   * Different for every call of a step, and the same when that call is tried again, or runs again after a crash with the same `id`.
   * Pass it on to a service that does the work only once per key, such as one for payments.
   * @example headers: { 'Idempotency-Key': idempotencyKey }
   */
  readonly idempotencyKey: string;
  /** Told about every step, given by the caller. One, or several. */
  readonly hooks?: Hook | readonly Hook[] | undefined;
}
