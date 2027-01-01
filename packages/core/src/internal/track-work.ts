import type { Scope } from '../types/step.ts';
import { sleep } from './timers.ts';

/** Where a scope keeps how to report what is still working inside a step, if its undo or a plugin around it may ask. */
export const workReporter = Symbol('workReporter');
export type ReportWork = (work: Promise<unknown>, scope: WorkScope) => void;
type WorkScope = Pick<Scope, 'signal' | typeof waitForAbandonedWork>;

/** Where a scope keeps how long to wait for work after the flow gave up on it: the closest `timeout` around it once more. */
export const waitForAbandonedWork = Symbol('waitForAbandonedWork');

/** Remembers what works inside a step, also after the step has given up on it. */
export function makeWorkTracker(reportToOuter: ReportWork | undefined) {
  const executions = new Map<Promise<unknown>, undefined>();
  const runningFunctions = new Map<Promise<unknown>, () => number>();
  const reportWork: ReportWork = (promise, scope) => {
    reportToOuter?.(promise, scope);
    keepUntilSettled(runningFunctions, promise, makeCountdown(scope));
  };
  /** For the step itself, which is also busy while it waits for another try. */
  const trackExecution = <Out>(promise: Promise<Out>) => {
    keepUntilSettled(executions, promise, undefined);
    return promise;
  };
  const waitUntilEnded = async () => {
    while (executions.size > 0) await Promise.allSettled(executions.keys());
    await Promise.all([...runningFunctions].map(([work, timeLeft]) => waitAtMost(timeLeft(), work)));
  };
  return { reportWork, trackExecution, waitUntilEnded };
}

function keepUntilSettled<Value>(unsettled: Map<Promise<unknown>, Value>, promise: Promise<unknown>, value: Value) {
  unsettled.set(promise, value);
  const remove = () => unsettled.delete(promise);
  promise.then(remove, remove);
}

/** Without a `timeout`. Docker ends a process 10 seconds after it asks it to stop, so this leaves time for the undos. */
const longestWaitWithoutTimeout = 5000;

/** Tells how much longer to wait. The time starts when the flow gives up on the work, so a failure much later doesn't wait again. */
function makeCountdown({ signal, [waitForAbandonedWork]: longestWait = longestWaitWithoutTimeout }: WorkScope) {
  let givenUpAt: number | undefined;
  signal.addEventListener('abort', () => (givenUpAt = performance.now()));
  return () => {
    const now = performance.now();
    return Math.max(0, (givenUpAt ?? now) + longestWait - now);
  };
}

/** A function that never ends would keep a lock forever, and would never be undone. */
async function waitAtMost(ms: number, work: Promise<unknown>) {
  const controller = new AbortController();
  await Promise.race([Promise.allSettled([work]), sleep(ms, controller.signal)]);
  controller.abort();
}
