import { assertPositiveInteger } from '../internal/assert.ts';
import { assertCanWait } from '../internal/timers.ts';
import type { Step } from '../types/step.ts';
import { wrap } from './wrap.ts';

/**
 * Fails a step that takes longer than `ms`, without cancelling the rest of the run.
 * @example retry(timeout(callBank, 2000), { attempts: 3 })
 */
export function timeout<In, Out, Context>(
  step: Step<In, Out, Context>,
  ms: number,
): Step<In, Promise<Awaited<Out>>, Context> {
  assertPositiveInteger('ms', ms);
  assertCanWait(ms);

  return wrap(step, async (_, scope, call): Promise<Awaited<Out>> => {
    const clock = new AbortController();
    const timer = setTimeout(() => clock.abort(new DOMException(`took longer than ${ms} ms`, 'TimeoutError')), ms);
    try {
      return await call(clock.signal);
    } finally {
      clearTimeout(timer);
    }
  });
}
