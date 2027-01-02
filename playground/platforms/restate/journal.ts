import { RestatePromise, type WorkflowContext } from '@restatedev/restate-sdk';
import type { Journal } from '@flow-wing/core';
import { setImmediate as nextTick } from 'node:timers/promises';

/**
 * Records the steps of a run in Restate. Restate lets only one promise be awaited at a time, or several with its own `race`. So this
 * waits for all steps that run now, and gives each output to the flow. After a crash, Restate repeats the order in which they ended.
 */
export function journalIn(ctx: WorkflowContext): Journal {
  const running = new Map<number, { ended: RestatePromise<Ended>; settle: (ended: Ended) => void }>();
  let calls = 0;
  let waiting = false;

  const waitForSteps = async () => {
    if (waiting) return;
    waiting = true;
    await nextTick(); // the flow may call more steps at the same time
    while (running.size) {
      const ended = await RestatePromise.race([...running.values()].map((step) => step.ended)).catch(
        (error: Error) => ({ error }),
      );
      // Without a call, it's the run that was cancelled, and so are all its steps
      const calls = 'call' in ended ? [ended.call] : [...running.keys()];
      for (const call of calls) {
        running.get(call)!.settle({ ...ended, call });
        running.delete(call);
      }
      await nextTick(); // the flow calls what comes next
    }
    waiting = false;
  };

  return {
    id: ctx.key,
    record: ({ name }, work) =>
      new Promise((resolve, reject) => {
        const call = ++calls;
        const ended = ctx.run(name, work).map((output, error): Ended => ({ call, output, error }));
        running.set(call, { ended, settle: ({ output, error }) => (error ? reject(error) : resolve(output)) });
        void waitForSteps();
      }),
  };
}
interface Ended {
  readonly call: number;
  readonly output?: unknown;
  readonly error?: Error | undefined;
}
