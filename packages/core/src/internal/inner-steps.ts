import { undoErrorsOf, errorToRejectWith, addUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { Scope } from '../types/step.ts';
import { abortInTurn, isCancelledWithItsFlow, onAbort } from './cancel.ts';
import { hasJournal } from './journal.ts';
import { mark, markOf, outerFlowHasEnded } from './marks.ts';
import { reportWork } from './track-work.ts';
import { untilAborted } from './until-aborted.ts';

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/** Starts something inside a group, or inside a plugin, with a scope of its own. */
export type StartStep<Context> = <Out>(call: (scope: Scope<Context>) => Promise<Out>) => Promise<Out>;

/** How a group or a plugin ended, and why nothing can start in it any more. */
interface Ending {
  readonly reason: unknown;
  /** Whether its code ended, and not because it was cancelled. */
  readonly byItself: boolean;
}

/** Makes its error only when a step needs it. Most don't, and an error takes longer than all the rest of a step. */
class EndedByItself implements Ending {
  readonly byItself = true;
  private error: DOMException | undefined;

  get reason() {
    return (this.error ??= new DOMException('what started it has ended', 'AbortError'));
  }
}

/** Runs the code of a group or a plugin. The steps that it starts never outlive it: they are cancelled, and undo their work. */
export async function withInnerSteps<Out, Context>(
  scope: Scope<Context>,
  code: (startStep: StartStep<Context>) => Promise<Out>,
): Promise<Out> {
  const { signal, path } = scope;
  const innerSteps = new InnerSteps(scope);
  try {
    const running = code((call) => innerSteps.start(call));
    reportWork(running, scope);
    // When the run is cancelled, the inner steps are too. Let them clean up: their errors say more precisely where.
    const output = await untilAborted(running, signal, () => innerSteps.waitUntilEnded());
    const allCameBack = innerSteps.allCameBack();
    await innerSteps.endUnneeded();
    if (!allCameBack) signal.throwIfAborted();
    return output;
  } catch (cause) {
    // After a cancel, the step that it cut short says more than one that could not start any more.
    const error = errorToRejectWith((signal.aborted && innerSteps.firstError) || cause, signal, path);
    await innerSteps.cancelAndWait({ reason: cause, byItself: true });
    throw addUndoErrors(error, innerSteps.undoErrors);
  }
}

class InnerSteps<Context> {
  private readonly running = new Set<Promise<unknown>>();
  /** One for each running step, because a signal gets slow when thousands of steps listen to it. */
  private readonly controllers = new Set<AbortController>();
  private readonly scope: Scope<Context>;
  private readonly stopListening: () => void;
  private ended: Ending | undefined;
  /** The first one after it was cancelled. */
  firstError: unknown;
  /** Whether two have run at the same time, so that its code can be between two steps in one place while it ends in another. */
  private hasBranches = false;
  /** Nothing can start any more, not even a step that the journal knows. */
  private isClosed = false;
  private readonly hasEnded: () => boolean;
  readonly undoErrors: FlowError[] = [];

  constructor(scope: Scope<Context>) {
    this.scope = scope;
    this.hasEnded = () => this.ended?.byItself || (markOf(scope, outerFlowHasEnded)?.() ?? false);
    this.stopListening = onAbort(scope.signal, () => this.cancelAll({ reason: scope.signal.reason, byItself: false }));
  }

  start<Out>(call: (scope: Scope<Context>) => Promise<Out>): Promise<Out> {
    if (this.ended && (this.isClosed || !hasJournal(this.scope))) {
      const tooLate = Promise.reject<Out>(this.ended.reason);
      tooLate.catch(() => {}); // as for the others, the caller may not get to wait for it
      return tooLate;
    }
    const controller = new AbortController();
    if (this.ended) controller.abort(this.ended.reason);
    this.controllers.add(controller); // before the call, because the step may cancel the run at once
    // Kept as the promise that the caller gets, so that `cancelAndWait` also handles its failure when the caller doesn't.
    const step = call(mark(this.scope, { signal: controller.signal, [outerFlowHasEnded]: this.hasEnded }))
      .catch((error: unknown) => {
        if (this.ended) this.firstError ??= error;
        this.undoErrors.push(...undoErrorsOf(error));
        throw error;
      })
      .finally(() => {
        this.running.delete(step);
        this.controllers.delete(controller);
      });
    this.hasBranches ||= this.running.size > 0;
    this.running.add(step);
    return step;
  }

  /** Cancels the ones that are still running. No other can do its work any more. */
  private cancelAll(ending: Ending) {
    this.ended ??= ending;
    for (const controller of this.controllers) abortInTurn(controller, ending.reason);
  }

  /**
   * Whether a flow inside a cancelled one got back all its steps from the journal. Then it ends as it did before, so that the flow
   * around it gets to its next step, which may have to be undone too.
   */
  allCameBack() {
    return hasJournal(this.scope) && isCancelledWithItsFlow(this.scope) && this.firstError === undefined;
  }

  /** Ends the ones that nobody waited for. It fails if their work can't be undone. */
  async endUnneeded() {
    const undoErrorsBefore = this.undoErrors.length;
    await this.cancelAndWait(new EndedByItself());
    if (this.undoErrors.length > undoErrorsBefore) throw new Error('could not undo a step that was no longer needed');
  }

  /** Cancels the ones that are still running, and waits until they have undone their work. */
  async cancelAndWait(ending: Ending) {
    this.stopListening();
    this.cancelAll(ending);
    // Not for the others, because that takes a moment, and could change which flow wins a race.
    if (this.hasBranches || this.running.size > 0) await this.waitUntilEnded();
    this.isClosed = true;
  }

  /**
   * Waits for the ones that are still running. With a journal, the code still gets back what was saved, one step after the other,
   * because all of it may have to be undone.
   */
  async waitUntilEnded() {
    do {
      await Promise.allSettled(this.running);
      if (hasJournal(this.scope)) await nextTask(); // the code may start another one now
    } while (this.running.size > 0);
  }
}
