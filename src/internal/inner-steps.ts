import { undoErrorsOf, whyItFailed, withUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { Scope, Step } from '../types/step.ts';
import { callStep } from './run-step.ts';
import type { StepCall } from './run-step.ts';
import { untilAborted } from './until-aborted.ts';

/** Calls a step inside a group. */
export type Start<Context> = <In, Out>(
  step: Step<In, Out, Context>,
  input: In,
  call: StepCall,
) => Promise<Awaited<Out>>;

/** Runs the code of a group. The steps that it starts never outlive it: they are cancelled, and undo their work. */
export async function withInnerSteps<Out, Context>(
  scope: Scope<Context>,
  code: (start: Start<Context>) => Promise<Out>,
): Promise<Out> {
  const { signal, path } = scope;
  const innerSteps = new InnerSteps(signal);
  const start: Start<Context> = (step, input, call) =>
    innerSteps.start((innerSignal) => callStep(step, input, { ...scope, signal: innerSignal }, call));
  try {
    // When the run is cancelled, the inner steps are too. Let them clean up: their errors say more precisely where.
    const output = await untilAborted(
      code(start),
      signal,
      async () => (await innerSteps.firstError()) ?? signal.reason,
    );
    signal.throwIfAborted();
    await innerSteps.endUnneeded();
    return output;
  } catch (cause) {
    await innerSteps.end(cause);
    throw withUndoErrors(whyItFailed(cause, signal, path), innerSteps.undoErrors);
  }
}

class InnerSteps {
  private readonly running = new Set<Promise<unknown>>();
  private readonly stop = new AbortController();
  private readonly parent: AbortSignal;
  private readonly cancel = () => this.stop.abort(this.parent.reason);
  readonly undoErrors: FlowError[] = [];

  constructor(parent: AbortSignal) {
    this.parent = parent;
    // Like `AbortSignal.any`, but faster.
    parent.addEventListener('abort', this.cancel, { once: true });
  }

  start<Out>(call: (signal: AbortSignal) => Promise<Out>): Promise<Out> {
    if (this.stop.signal.aborted) {
      const tooLate = Promise.reject<Out>(this.stop.signal.reason);
      tooLate.catch(() => {}); // as for the others, the caller may not get to wait for it
      return tooLate;
    }
    // Kept as the promise that the group gets, so that `end` also handles its failure when the group doesn't.
    const inner = call(this.stop.signal)
      .catch((error: unknown) => {
        this.undoErrors.push(...undoErrorsOf(error));
        throw error;
      })
      .finally(() => this.running.delete(inner));
    this.running.add(inner);
    return inner;
  }

  /** Waits for the ones that are still running, and returns the first error among them. */
  async firstError(): Promise<unknown> {
    const settled = await Promise.allSettled(this.running);
    return settled.find((inner) => inner.status === 'rejected')?.reason;
  }

  /** Ends the ones that the group didn't wait for. It fails if their work can't be undone. */
  async endUnneeded() {
    const before = this.undoErrors.length;
    await this.end(new DOMException('the flow that started it has ended', 'AbortError'));
    if (this.undoErrors.length > before) throw new Error('could not undo a step that was no longer needed');
  }

  /** Cancels the ones that are still running, and waits until they have undone their work. No other can start any more. */
  async end(reason: unknown) {
    this.parent.removeEventListener('abort', this.cancel);
    this.stop.abort(reason);
    await Promise.allSettled(this.running);
  }
}
