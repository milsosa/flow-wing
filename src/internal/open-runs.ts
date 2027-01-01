import { FlowError } from '../errors.ts';
import { assertTimerCanWait } from './assert.ts';
import { sleep } from './timers.ts';

interface OpenRun {
  readonly ended: Promise<unknown>;
  /** Cancels it. */
  readonly cancel: AbortController;
  /** Whether it can carry on in another process, and so doesn't have to end in this one. */
  readonly hasJournal: boolean;
}

/** How a run is started. */
interface StartOptions {
  readonly signal: AbortSignal | undefined;
  readonly path: readonly string[];
  readonly hasJournal: boolean;
}

export interface ShutdownOptions {
  /** How many milliseconds runs may still take to end by themselves. 5 seconds by default. */
  readonly timeout?: number;
}

/** Half of the 10 seconds that Docker gives a process to stop, so that the other half is left for undoing. */
const defaultTimeout = 5000;

/** The runs of an app that have not ended yet, so that it can stop without leaving work half done. */
export class OpenRuns {
  readonly runs = new Set<OpenRun>();
  private isShutDown = false;

  /** Starts a run, unless the app is stopping. Calls `work` with a signal that also aborts when the app can't wait any longer. */
  async track<Out>(
    name: string,
    { signal, path, hasJournal }: StartOptions,
    work: (signal: AbortSignal) => Promise<Out>,
  ): Promise<Out> {
    // A flow that a step calls by hand is part of a run that is open already.
    if (this.isShutDown && path.length === 0) throw new FlowError([name], new Error('the app is shutting down'));
    const cancel = new AbortController();
    const running = work(signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal);
    const run = { ended: running.catch(() => {}), cancel, hasJournal };
    this.runs.add(run);
    try {
      return await running;
    } finally {
      this.runs.delete(run);
    }
  }

  async shutdown({ timeout = defaultTimeout }: ShutdownOptions = {}): Promise<void> {
    assertTimerCanWait('timeout', timeout);
    this.isShutDown = true;
    const allEnded = new AbortController();
    void waitFor([...this.runs]).then(() => allEnded.abort());
    await sleep(timeout, allEnded.signal);

    // A run with a journal is not cancelled, or each deploy would undo it. It carries on when the app starts again.
    const toCancel = [...this.runs].filter(({ hasJournal }) => !hasJournal);
    for (const { cancel } of toCancel) cancel.abort(new Error('the app is shutting down'));
    await waitFor(toCancel);
  }
}

const waitFor = (runs: readonly OpenRun[]) => Promise.all(runs.map(({ ended }) => ended));

/** Starts a run as one of its app. A flow that was made without `createFlow` has no app, so nothing waits for its runs. */
export function trackRun<Out>(
  openRuns: OpenRuns | undefined,
  name: string,
  options: StartOptions,
  work: (signal: AbortSignal) => Promise<Out>,
): Promise<Out> {
  return openRuns ? openRuns.track(name, options, work) : work(options.signal ?? new AbortController().signal);
}
