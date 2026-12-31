import { undoErrorsOf, whyItFailed, withUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { Scope } from '../types/step.ts';
import { untilAborted } from './until-aborted.ts';
import { work } from './work.ts';

/** Starts something inside a group, or inside a plugin. */
export type Start = <Out>(call: (signal: AbortSignal) => Promise<Out>) => Promise<Out>;

/** Runs the code of a group or a plugin. The steps that it starts never outlive it: they are cancelled, and undo their work. */
export async function withInnerSteps<Out, Context>(
  { signal, path, [work]: track }: Scope<Context>,
  code: (start: Start) => Promise<Out>,
): Promise<Out> {
  const innerSteps = new InnerSteps(signal);
  try {
    const running = code((call) => innerSteps.start(call));
    track?.(running);
    // When the run is cancelled, the inner steps are too. Let them clean up: their errors say more precisely where.
    const output = await untilAborted(running, signal, async () => (await innerSteps.firstError()) ?? signal.reason);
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
  /** One for each running step, because a signal gets slow when thousands of steps listen to it. */
  private readonly stops = new Set<AbortController>();
  private readonly parent: AbortSignal;
  private readonly cancel = () => this.abort(this.parent.reason);
  private ended: { readonly reason: unknown } | undefined;
  readonly undoErrors: FlowError[] = [];

  constructor(parent: AbortSignal) {
    this.parent = parent;
    parent.addEventListener('abort', this.cancel, { once: true });
  }

  start<Out>(call: (signal: AbortSignal) => Promise<Out>): Promise<Out> {
    if (this.ended) {
      const tooLate = Promise.reject<Out>(this.ended.reason);
      tooLate.catch(() => {}); // as for the others, the caller may not get to wait for it
      return tooLate;
    }
    const stop = new AbortController();
    this.stops.add(stop); // before the call, because the step may cancel the run at once
    // Kept as the promise that the caller gets, so that `end` also handles its failure when the caller doesn't.
    const inner = call(stop.signal)
      .catch((error: unknown) => {
        this.undoErrors.push(...undoErrorsOf(error));
        throw error;
      })
      .finally(() => {
        this.running.delete(inner);
        this.stops.delete(stop);
      });
    this.running.add(inner);
    return inner;
  }

  /** Cancels the ones that are still running. No other can start any more. */
  private abort(reason: unknown) {
    this.ended ??= { reason };
    for (const stop of this.stops) stop.abort(reason);
  }

  /** Waits for the ones that are still running, and returns the first error among them. */
  async firstError(): Promise<unknown> {
    const settled = await Promise.allSettled(this.running);
    return settled.find((inner) => inner.status === 'rejected')?.reason;
  }

  /** Ends the ones that nobody waited for. It fails if their work can't be undone. */
  async endUnneeded() {
    const before = this.undoErrors.length;
    await this.end(new DOMException('what started it has ended', 'AbortError'));
    if (this.undoErrors.length > before) throw new Error('could not undo a step that was no longer needed');
  }

  /** Cancels the ones that are still running, and waits until they have undone their work. */
  async end(reason: unknown) {
    this.parent.removeEventListener('abort', this.cancel);
    this.abort(reason);
    await Promise.allSettled(this.running);
  }
}
