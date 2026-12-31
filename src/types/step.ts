import type { undoList, UndoList } from '../internal/undo.ts';
import type { Engine } from './engine.ts';
import type { heldLocks, runningCalls } from '../internal/locked.ts';
import type { Hooks } from './hooks.ts';
import type { Locks } from './locks.ts';

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, scope: Scope<Context>) => Out;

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
  /** Decides how steps are run, given by the caller. Steps simply run without one. */
  readonly engine?: Engine | undefined;
  /** Where the steps with a `lock` get it, given by the caller. This process, by default. */
  readonly locks?: Locks | undefined;
  /**
   * Calls another step from inside this one, keeping the context, signal and path.
   * @example flow<User>().pipe((user, { run }) => run(user.isPro ? proSetup : freeSetup, user))
   */
  readonly run: <In, Out>(step: Step<In, Out, Context>, input: In) => Promise<Awaited<Out>>;
  /** Collects how to undo the steps that ran, for the step around them. Internal. */
  readonly [undoList]?: UndoList;
  readonly [runningCalls]?: Set<Promise<unknown>>;
  readonly [heldLocks]?: readonly string[];
}
