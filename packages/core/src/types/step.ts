import type { cancellers, outerFlowHasEnded } from '../internal/cancel.ts';
import type { stepDefaults } from '../internal/options.ts';
import type { PluginList, plugins } from '../internal/plugins.ts';
import type { JournalPlace, journalPlace } from '../internal/journal.ts';
import type { undoList, UndoList } from '../internal/undo.ts';
import type { ReportWork, waitForAbandonedWork, workReporter } from '../internal/track-work.ts';
import type { Hooks } from './hooks.ts';
import type { StepOptions } from './options.ts';
import type { NoPlugins, OptionsWith, Plugins } from './plugin.ts';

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
}

/** Calls a step. The options come after the input, which can be left out for a step that needs none. */
export interface Run<Context, Given extends Plugins = NoPlugins> {
  <Out>(step: Step<undefined, Out, Context>): Promise<Awaited<Out>>;
  <In, Out>(step: Step<In, Out, Context>, input: In, options?: OptionsWith<Given, In>): Promise<Awaited<Out>>;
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
  /** The id of this run. Random, unless the caller gave one. */
  readonly id: string;
  /**
   * Different for every call of a step, and the same when that call is tried again, or runs again after a crash with the same `id`.
   * Pass it on to a service that does the work only once per key, such as a bank.
   * @example headers: { 'Idempotency-Key': idempotencyKey }
   */
  readonly idempotencyKey: string;
  /** Told about every step, given by the caller. One, or several. */
  readonly hooks?: Hooks | readonly Hooks[] | undefined;
  /** Options of the steps that don't set their own. Internal. */
  readonly [stepDefaults]?: StepOptions | undefined;
  /** Where the step is in the journal of the run. Internal. */
  readonly [journalPlace]?: JournalPlace | undefined;
  /** The plugins of the app. Internal. */
  readonly [plugins]?: PluginList | undefined;
  /** Told about the work inside a step that has an undo, or a plugin around it. Internal. */
  readonly [workReporter]?: ReportWork | undefined;
  /** How long an undo or a plugin waits for work that was given up on. Internal. */
  readonly [waitForAbandonedWork]?: number | undefined;
  /** Whether a flow around the step has ended by itself, so that nobody needs the step any more. Internal. */
  readonly [outerFlowHasEnded]?: (() => boolean) | undefined;
  /** What can cancel the step, from the outside in: the run, and each timeout or plugin around it. Internal. */
  readonly [cancellers]?: readonly AbortController[] | undefined;
  /** Collects how to undo the steps that ran, for the step around them. Internal. */
  readonly [undoList]?: UndoList | undefined;
}
