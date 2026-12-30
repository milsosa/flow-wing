import { toFlowError } from '../errors.ts';
import { assertPositiveInteger } from '../internal/assert.ts';
import { assertCanWait, sleep } from '../internal/timers.ts';
import type { RetryOptions } from '../types/options.ts';
import type { Step } from '../types/step.ts';
import { wrap } from './wrap.ts';

/**
 * Runs a step again when it fails. Gives up with the last error, or when an undo failed. Cancelling the run stops it.
 * @example retry(callBank, { attempts: 3, delay: 200, shouldRetry: ({ cause }) => cause instanceof BankTimeout })
 */
export function retry<In, Out, Context>(
  step: Step<In, Out, Context>,
  { attempts, delay = 0, shouldRetry = () => true }: RetryOptions,
): Step<In, Promise<Awaited<Out>>, Context> {
  assertPositiveInteger('attempts', attempts);
  if (typeof delay === 'number') assertCanWait(delay);

  return wrap(step, async (_, scope, call): Promise<Awaited<Out>> => {
    for (let failures = 1; ; failures++) {
      try {
        return await call();
      } catch (cause) {
        const error = toFlowError(cause, scope.path);
        // After a failed undo, another try could do the same work twice.
        if (scope.signal.aborted || failures === attempts || error.undoErrors.length > 0) throw error;
        if (!shouldRetry(error)) throw error;

        const ms = typeof delay === 'number' ? delay : delay(failures);
        assertCanWait(ms, { cause: error });
        await sleep(ms, scope.signal);
      }
    }
  });
}
