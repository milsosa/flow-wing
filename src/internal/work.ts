import { sleep } from './timers.ts';

/** Where a scope keeps how to report what is still working inside a step, if a plugin around it may ask. */
export const work = Symbol('work');
export type Track = (work: Promise<unknown>) => void;

/** Remembers what works inside a step, also after the step has given up on it. */
export function trackWork(around: Track | undefined, longest = 30_000) {
  const executing = new Set<Promise<unknown>>();
  const functions = new Set<Promise<unknown>>();
  const track: Track = (promise) => {
    around?.(promise);
    keep(functions, promise);
  };
  /** For the step itself, which is also busy while it waits for another try. */
  const watch = <Out>(promise: Promise<Out>) => {
    keep(executing, promise);
    return promise;
  };
  const ended = async () => {
    await allEnded(executing);
    if (functions.size === 0) return;
    // A function that never ends would keep a lock forever, and with it the undo that needs the same lock.
    const stop = new AbortController();
    await Promise.race([allEnded(functions), sleep(longest, stop.signal)]);
    stop.abort();
  };
  return { track, watch, ended };
}

function keep(running: Set<Promise<unknown>>, promise: Promise<unknown>) {
  const done = () => running.delete(promise);
  running.add(promise);
  promise.then(done, done);
}

async function allEnded(running: ReadonlySet<Promise<unknown>>) {
  while (running.size > 0) await Promise.allSettled(running);
}
