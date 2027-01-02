import type { StepOptions } from '../types/options.ts';
import type { JournalPlace } from './journal.ts';
import type { PluginList } from './plugins.ts';
import type { WorkTracker } from './track-work.ts';
import type { UndoList } from './undo.ts';

// All that flow-wing itself keeps in a scope, next to what a step sees there.
//
// A step that is called with `run` inherits every mark, unless its comment says what it gets instead. A flow that a step calls by hand
// starts anew, and inherits only the ones that say so.

/** Whether the run has a journal. A flow called by hand inherits it: it isn't saved on its own, but the step that calls it is. */
export const isInSavedRun = Symbol('isInSavedRun');

/** Where the step is in the journal. Each step gets its own. A flow called by hand counts as one more call of its step. */
export const journalPlace = Symbol('journalPlace');

/** Options of the steps that don't set their own. A flow made by `createFlow` brings its own. */
export const stepDefaults = Symbol('stepDefaults');

/** The plugins of the app, in the order in which they go around a step. */
export const plugins = Symbol('plugins');

/** Whether a flow around the step has ended by itself, and not because the run was cancelled or took too long. */
export const outerFlowHasEnded = Symbol('outerFlowHasEnded');

/** What can cancel the step, from the outside in: the run, and each timeout or plugin around it, which adds its own. */
export const cancellers = Symbol('cancellers');

/** Collects how to undo the steps that ran, for the step around them. Each step gets a new one. */
export const undoList = Symbol('undoList');

/** Remembers the work inside a step that has an undo, or a plugin around it. */
export const workTracker = Symbol('workTracker');

/** How long an undo or a plugin waits for work that was given up on: the closest `timeout` around it once more. */
export const longestWait = Symbol('longestWait');

/** What each mark holds. */
export interface Marks {
  readonly [isInSavedRun]?: boolean | undefined;
  readonly [journalPlace]?: JournalPlace | undefined;
  readonly [stepDefaults]?: StepOptions | undefined;
  readonly [plugins]?: PluginList | undefined;
  readonly [outerFlowHasEnded]?: (() => boolean) | undefined;
  readonly [cancellers]?: readonly AbortController[] | undefined;
  readonly [undoList]?: UndoList | undefined;
  readonly [workTracker]?: WorkTracker | undefined;
  readonly [longestWait]?: number | undefined;
}

/** The same scope with these marks, and maybe another signal. It keeps its others. */
export const mark = <Given extends Marks>(scope: Given, added: Marks & { readonly signal?: AbortSignal }): Given => ({
  ...scope,
  ...added,
});

/** Asks a scope for one of its marks. */
export const markOf = <Mark extends keyof Marks>(scope: Marks, name: Mark): Marks[Mark] => scope[name];
