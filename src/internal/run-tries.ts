import { toFlowError } from '../errors.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope } from '../types/step.ts';
import { waitBeforeRetry } from './options.ts';
import { sleep, withTimeLimit } from './timers.ts';

/** Runs a step as often as its options allow, each time for as long as they allow. */
export async function runTries<Out>(
  { timeout, retry }: StepOptions,
  { signal, path }: Pick<Scope, 'signal' | 'path'>,
  runOnce: (signal: AbortSignal) => Promise<Out>,
): Promise<Out> {
  for (let failures = 1; ; failures++) {
    try {
      return await (timeout ? withTimeLimit(timeout, signal, runOnce) : runOnce(signal));
    } catch (cause) {
      const error = toFlowError(cause, path);
      // After a failed undo, another try could do the same work twice.
      if (!retry || signal.aborted || error.undoErrors.length > 0) throw error;
      const ms = waitBeforeRetry(retry, error, failures, path);
      if (ms === false) throw error;
      await sleep(ms, signal); // if the run is cancelled meanwhile, the next try fails at once
    }
  }
}
