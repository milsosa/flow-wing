import type { FlowError } from '../errors.ts';
import { assertPositiveInteger } from '../internal/assert.ts';
import { sleep } from '../internal/timers.ts';
import type { Retry } from '../types/built-in-steps.ts';
import type { Step } from '../types/step.ts';
import { wrap } from './wrap.ts';

/**
 * Runs a step again when it fails. Gives up with the last error, or when an undo failed. Cancelling the run stops it.
 * @example retry(callBank, { attempts: 3, delay: 200, when: ({ cause }) => cause instanceof BankTimeout })
 */
export function retry<In, Out, Context>(
  step: Step<In, Out, Context>,
  { attempts, delay = 0, when = () => true }: Retry,
): Step<In, Promise<Awaited<Out>>, Context> {
  assertPositiveInteger('attempts', attempts);

  return wrap(step, async (_, scope, call): Promise<Awaited<Out>> => {
    for (let failures = 1; ; failures++) {
      try {
        return await call();
      } catch (error) {
        const { undoErrors } = error as FlowError;
        // After a failed undo, another try could do the same work twice.
        if (scope.signal.aborted || failures === attempts || undoErrors.length > 0) throw error;
        if (!when(error as FlowError)) throw error;
      }
      await sleep(typeof delay === 'number' ? delay : delay(failures), scope.signal);
    }
  });
}
