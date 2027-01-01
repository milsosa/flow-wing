import { FlowError } from '../errors.ts';
import type { Watcher } from './hooks.ts';
import { assertTimerCanWait } from './assert.ts';
import { sleep } from './timers.ts';

interface OpenRun extends Pick<StartOptions, 'id' | 'hasJournal' | 'watchers'> {
  readonly ended: Promise<void>;
  /** Cancels it. */
  readonly cancel: AbortController;
}

/** How a run is started. */
interface StartOptions {
  readonly signal: AbortSignal | undefined;
  readonly path: readonly string[];
  readonly id: string;
  /** Whether it can carry on in another process, and so doesn't have to end in this one. */
  readonly hasJournal: boolean;
  /** Hooks that joined the run after it started. A flow that a step runs by hand has none, because its run has them. */
  readonly watchers?: Set<Watcher> | undefined;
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
    { signal, path, id, hasJournal, watchers }: StartOptions,
    work: (signal: AbortSignal) => Promise<Out>,
  ): Promise<Out> {
    // A flow that a step calls by hand is part of a run that is open already.
    if (this.isShutDown && path.length === 0) throw new FlowError([name], new Error('the app is shutting down'));
    const cancel = new AbortController();
    let end = () => {};
    const ended = new Promise<void>((resolve) => (end = resolve));
    const run = { ended, cancel, id, hasJournal, watchers };
    this.runs.add(run);
    try {
      return await work(signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal);
    } finally {
      this.runs.delete(run);
      end();
    }
  }

  /** Lets hooks join the open run with this id. Returns what makes them leave, or `undefined` if there is no such run. */
  watch(id: string, watcher: Watcher): (() => void) | undefined {
    const joined = [...this.runs].flatMap((run) => (run.id === id && run.watchers ? [run.watchers] : []));
    if (joined.length === 0) return undefined;
    for (const watchers of joined) watchers.add(watcher);
    return () => {
      for (const watchers of joined) watchers.delete(watcher);
    };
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
