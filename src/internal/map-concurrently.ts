import { toFlowError, undoErrorsOf, withUndoErrors } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { ConcurrencyOptions } from '../types/options.ts';
import type { Scope } from '../types/step.ts';
import { assertPositiveInteger } from './assert.ts';
import { createScope } from './run-step.ts';

/** Checked when a step is made, so that a mistake shows up before anything runs. */
export function checkedLimit({ concurrency = Infinity }: ConcurrencyOptions = {}): number {
  if (concurrency !== Infinity) assertPositiveInteger('concurrency', concurrency);
  return concurrency;
}

/** Like `Promise.all(items.map(fn))`, but at most `limit` run at once, and the first failure aborts the rest. */
export async function mapConcurrently<Item, Result, Context>(
  items: readonly Item[],
  limit: number,
  scope: Scope<Context>,
  fn: (item: Item, scope: Scope<Context>, index: number) => Promise<Result>,
): Promise<Result[]> {
  const siblings = new AbortController();
  const itemScope = createScope({ ...scope, signal: AbortSignal.any([scope.signal, siblings.signal]) });
  const results = new Array<Result>(items.length);
  const undoErrors: FlowError[] = [];
  const queue = items.entries();

  // Workers share one queue, so each item is taken once.
  const worker = async () => {
    for (const [index, item] of queue) {
      try {
        results[index] = await fn(item, itemScope, index);
      } catch (error) {
        siblings.abort(error);
        undoErrors.push(...undoErrorsOf(error));
      }
      // The first failure is the reason, even if an aborted sibling gets here before it.
      siblings.signal.throwIfAborted();
    }
  };

  // Wait for every worker: a failure aborts the others, but they may still have steps to undo.
  await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (siblings.signal.aborted) throw withUndoErrors(toFlowError(siblings.signal.reason, scope.path), undoErrors);
  return results;
}
