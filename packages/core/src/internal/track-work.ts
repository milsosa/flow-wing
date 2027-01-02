import type { Scope } from '../types/step.ts';
import { onAbort } from './cancel.ts';
import { longestWait, markOf } from './marks.ts';
import type { Marks } from './marks.ts';
import { sleep } from './timers.ts';

export type ReportWork = (work: Promise<unknown>, scope: WorkScope) => void;
type WorkScope = Marks & Pick<Scope, 'signal'>;

/** Remembers what works inside a step, also after the step has given up on it. */
export function makeWorkTracker(reportToOuter: ReportWork | undefined) {
  const executions = new Map<Promise<unknown>, undefined>();
  const runningFunctions = new Map<Promise<unknown>, () => number>();
  const reportWork: ReportWork = (promise, scope) => {
    reportToOuter?.(promise, scope);
    const { timeLeft, stopListening } = makeCountdown(scope);
    keepUntilSettled(runningFunctions, promise, timeLeft);
    whenSettled(promise, stopListening);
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
  whenSettled(promise, () => unsettled.delete(promise));
}

const whenSettled = (promise: Promise<unknown>, react: () => void) => void promise.then(react, react);

/** Without a `timeout`. Docker ends a process 10 seconds after it asks it to stop, so this leaves time for the undos. */
const longestWaitWithoutTimeout = 5000;

/** Tells how much longer to wait. The time starts when the flow gives up on the work, so a failure much later doesn't wait again. */
function makeCountdown(scope: WorkScope) {
  const wait = markOf(scope, longestWait) ?? longestWaitWithoutTimeout;
  let givenUpAt: number | undefined;
  const stopListening = onAbort(scope.signal, () => (givenUpAt = performance.now()));
  const timeLeft = () => {
    const now = performance.now();
    return Math.max(0, (givenUpAt ?? now) + wait - now);
  };
  return { timeLeft, stopListening };
}

/** A function that never ends would keep a lock forever, and would never be undone. */
async function waitAtMost(ms: number, work: Promise<unknown>) {
  const controller = new AbortController();
  await Promise.race([Promise.allSettled([work]), sleep(ms, controller.signal)]);
  controller.abort();
}
