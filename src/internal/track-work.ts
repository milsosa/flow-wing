import { sleep } from './timers.ts';

/** Where a scope keeps how to report what is still working inside a step, if a plugin around it may ask. */
export const workReporter = Symbol('workReporter');
export type ReportWork = (work: Promise<unknown>) => void;

/** Remembers what works inside a step, also after the step has given up on it. */
export function makeWorkTracker(reportToOuter: ReportWork | undefined, longestWait = 30_000) {
  const executions = new Set<Promise<unknown>>();
  const runningFunctions = new Set<Promise<unknown>>();
  const reportWork: ReportWork = (promise) => {
    reportToOuter?.(promise);
    addUntilSettled(runningFunctions, promise);
  };
  /** For the step itself, which is also busy while it waits for another try. */
  const trackExecution = <Out>(promise: Promise<Out>) => {
    addUntilSettled(executions, promise);
    return promise;
  };
  const waitUntilEnded = async () => {
    await waitForAll(executions);
    // A function that never ends would keep a lock forever, and with it the undo that needs the same lock.
    const controller = new AbortController();
    await Promise.race([waitForAll(runningFunctions), sleep(longestWait, controller.signal)]);
    controller.abort();
  };
  return { reportWork, trackExecution, waitUntilEnded };
}

function addUntilSettled(unsettled: Set<Promise<unknown>>, promise: Promise<unknown>) {
  const remove = () => unsettled.delete(promise);
  unsettled.add(promise);
  promise.then(remove, remove);
}

async function waitForAll(unsettled: ReadonlySet<Promise<unknown>>) {
  while (unsettled.size > 0) await Promise.allSettled(unsettled);
}
