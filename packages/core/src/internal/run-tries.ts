import { toFlowError } from '../errors.ts';
import type { StepOptions } from '../types/options.ts';
import type { Scope } from '../types/step.ts';
import type { TellRetry } from './hooks.ts';
import { delayBeforeRetry } from './options.ts';
import { sleep } from './timers.ts';

/** Runs a step as often as `retry` allows. */
export async function runTries<Out>(
  retry: StepOptions['retry'],
  { signal, path }: Pick<Scope, 'signal' | 'path'>,
  tellRetry: TellRetry,
  runTry: () => Promise<Out>,
): Promise<Out> {
  for (let failures = 1; ; failures++) {
    try {
      return await runTry();
    } catch (cause) {
      const error = toFlowError(cause, path);
      // After a failed undo, another try could do the same work twice.
      if (!retry || signal.aborted || error.undoErrors.length > 0) throw error;
      const ms = delayBeforeRetry(retry, error, failures, path);
      if (ms === false) throw error;
      tellRetry({ error, failures, delay: ms });
      await sleep(ms, signal); // if the run is cancelled meanwhile, the next try fails at once
    }
  }
}
