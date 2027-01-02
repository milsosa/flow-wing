import type { Scope } from '../types/step.ts';
import { onAbort } from './cancel.ts';
import { longestWait, markOf, workTracker } from './marks.ts';
import type { Marks } from './marks.ts';
import { sleep } from './timers.ts';

type WorkScope = Marks & Pick<Scope, 'signal'>;

/** A function that was started and has not ended yet. */
interface Work {
  readonly promise: Promise<unknown>;
  /** How much longer to wait for it, in milliseconds. */
  readonly timeLeft: () => number;
}

/** Tells everything around a step that waits for its work, also after the step has given up on it. */
export function reportWork(promise: Promise<unknown>, scope: WorkScope): void {
  const tracker = markOf(scope, workTracker);
  if (!tracker) return;
  const { timeLeft, stopListening } = makeCountdown(scope);
  const work = { promise, timeLeft };
  tracker.add(work);
  whenSettled(promise, () => {
    stopListening();
    tracker.remove(work);
  });
}

/**
 * Remembers what works inside a step. A tracker with work left is itself work of the one around it, so each function is kept in one
 * place, however many undos and plugins are around it.
 */
export class WorkTracker {
  private readonly outer: WorkTracker | undefined;
  private readonly executions = new Set<Promise<unknown>>();
  readonly running = new Set<Work | WorkTracker>();

  constructor(outer: WorkTracker | undefined) {
    this.outer = outer;
  }

  add(work: Work | WorkTracker): void {
    // Stryker disable next-line ConditionalExpression: adding it again changes nothing, but would take longer with every plugin
    if (this.running.size === 0) this.outer?.add(this);
    this.running.add(work);
  }

  remove(work: Work | WorkTracker): void {
    this.running.delete(work);
    if (this.running.size === 0) this.outer?.remove(this);
  }

  /** For the step itself, which is also busy while it waits for another try. */
  trackExecution<Out>(promise: Promise<Out>): Promise<Out> {
    this.executions.add(promise);
    whenSettled(promise, () => this.executions.delete(promise));
    return promise;
  }

  async waitUntilEnded(): Promise<void> {
    while (this.executions.size > 0) await Promise.allSettled(this.executions);
    await Promise.all(this.allWork().map(({ promise, timeLeft }) => waitAtMost(timeLeft(), promise)));
  }

  private allWork(): Work[] {
    return [...this.running].flatMap((work) => (work instanceof WorkTracker ? work.allWork() : work));
  }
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
