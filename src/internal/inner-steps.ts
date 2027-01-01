import { undoErrorsOf, errorToRejectWith, addUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { Scope } from '../types/step.ts';
import { untilAborted } from './until-aborted.ts';
import { workReporter } from './track-work.ts';

/** Where a scope keeps whether a flow around it has ended by itself, and not because the run was cancelled or took too long. */
export const outerFlowHasEnded = Symbol('outerFlowHasEnded');
type InnerScope = Pick<Scope, 'signal' | typeof outerFlowHasEnded>;

/** Starts something inside a group, or inside a plugin. */
export type StartStep = <Out>(call: (scope: InnerScope) => Promise<Out>) => Promise<Out>;

/** Runs the code of a group or a plugin. The steps that it starts never outlive it: they are cancelled, and undo their work. */
export async function withInnerSteps<Out, Context>(
  scope: Scope<Context>,
  code: (startStep: StartStep) => Promise<Out>,
): Promise<Out> {
  const { signal, path } = scope;
  const innerSteps = new InnerSteps(scope);
  try {
    const running = code((call) => innerSteps.start(call));
    scope[workReporter]?.(running, scope);
    // When the run is cancelled, the inner steps are too. Let them clean up: their errors say more precisely where.
    const output = await untilAborted(running, signal, () => innerSteps.waitForFirstError());
    signal.throwIfAborted();
    await innerSteps.endUnneeded();
    return output;
  } catch (cause) {
    await innerSteps.cancelAndWait(cause);
    throw addUndoErrors(errorToRejectWith(cause, signal, path), innerSteps.undoErrors);
  }
}

class InnerSteps {
  private readonly running = new Set<Promise<unknown>>();
  /** One for each running step, because a signal gets slow when thousands of steps listen to it. */
  private readonly controllers = new Set<AbortController>();
  private readonly parentSignal: AbortSignal;
  private readonly onParentAbort = () => this.cancelAll(this.parentSignal.reason);
  private ended: { readonly reason: unknown } | undefined;
  private endedByItself = false;
  private readonly hasEnded: () => boolean;
  readonly undoErrors: FlowError[] = [];

  constructor({ signal, [outerFlowHasEnded]: outerHasEnded }: InnerScope) {
    this.parentSignal = signal;
    this.hasEnded = () => this.endedByItself || (outerHasEnded?.() ?? false);
    signal.addEventListener('abort', this.onParentAbort);
  }

  start<Out>(call: (scope: InnerScope) => Promise<Out>): Promise<Out> {
    if (this.ended) {
      const tooLate = Promise.reject<Out>(this.ended.reason);
      tooLate.catch(() => {}); // as for the others, the caller may not get to wait for it
      return tooLate;
    }
    const controller = new AbortController();
    this.controllers.add(controller); // before the call, because the step may cancel the run at once
    // Kept as the promise that the caller gets, so that `cancelAndWait` also handles its failure when the caller doesn't.
    const step = call({ signal: controller.signal, [outerFlowHasEnded]: this.hasEnded })
      .catch((error: unknown) => {
        this.undoErrors.push(...undoErrorsOf(error));
        throw error;
      })
      .finally(() => {
        this.running.delete(step);
        this.controllers.delete(controller);
      });
    this.running.add(step);
    return step;
  }

  /** Cancels the ones that are still running. No other can start any more. */
  private cancelAll(reason: unknown) {
    this.ended ??= { reason };
    for (const controller of this.controllers) controller.abort(reason);
  }

  /** Waits for the ones that are still running, and returns the first error among them. */
  async waitForFirstError(): Promise<unknown> {
    const settled = await Promise.allSettled(this.running);
    return settled.find((outcome) => outcome.status === 'rejected')?.reason;
  }

  /** Ends the ones that nobody waited for. It fails if their work can't be undone. */
  async endUnneeded() {
    const undoErrorsBefore = this.undoErrors.length;
    await this.cancelAndWait(new DOMException('what started it has ended', 'AbortError'));
    if (this.undoErrors.length > undoErrorsBefore) throw new Error('could not undo a step that was no longer needed');
  }

  /** Cancels the ones that are still running, and waits until they have undone their work. */
  async cancelAndWait(reason: unknown) {
    this.parentSignal.removeEventListener('abort', this.onParentAbort);
    this.endedByItself ||= !this.ended;
    this.cancelAll(reason);
    await Promise.allSettled(this.running);
  }
}
