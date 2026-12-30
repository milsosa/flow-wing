import { toFlowError, undoErrorsOf, withUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { Concurrency } from '../types/built-in-steps.ts';
import type { Scope } from '../types/step.ts';
import { assertPositiveInteger } from './assert.ts';
import { createScope } from './run-step.ts';

/** Like `Promise.all(items.map(fn))`, but limited, and the first failure aborts the rest. */
export function createMapper({ concurrency = Infinity }: Concurrency = {}) {
  if (concurrency !== Infinity) assertPositiveInteger('concurrency', concurrency);

  return async <Item, Result, Context>(
    items: readonly Item[],
    scope: Scope<Context>,
    fn: (item: Item, scope: Scope<Context>, index: number) => Promise<Result>,
  ): Promise<Result[]> => {
    const siblings = new AbortController();
    const childScope = createScope({ ...scope, signal: AbortSignal.any([scope.signal, siblings.signal]) });
    const results = new Array<Result>(items.length);
    const undoErrors: FlowError[] = [];
    const queue = items.entries();

    // Workers share one queue, so each item is taken once.
    const worker = async () => {
      for (const [index, item] of queue) {
        try {
          results[index] = await fn(item, childScope, index);
        } catch (error) {
          siblings.abort(error);
          undoErrors.push(...undoErrorsOf(error));
        }
        // The first failure is the reason, even if an aborted sibling gets here before it.
        siblings.signal.throwIfAborted();
      }
    };

    // Wait for every worker: a failure aborts the others, but they may still have steps to undo.
    await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    if (siblings.signal.aborted) throw withUndoErrors(toFlowError(siblings.signal.reason, scope.path), undoErrors);
    return results;
  };
}
