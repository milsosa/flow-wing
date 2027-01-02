import { FlowError } from '../errors.ts';
import type { Hook } from '../types/hooks.ts';
import { passOnTo } from './hooks.ts';
import type { Watcher } from './hooks.ts';
import { assertTimerCanWait } from './assert.ts';
import { sleep } from './timers.ts';

/** How a run is started. */
interface StartOptions {
  readonly id: string;
  readonly signal: AbortSignal | undefined;
  /** Whether a step called this flow by hand, so that it belongs to a run that is open already. */
  readonly isPartOfRun: boolean;
  /** Whether it can carry on in another process, and so doesn't have to end in this one. */
  readonly canCarryOn: boolean;
}

interface OpenRun extends StartOptions {
  readonly ended: Promise<void>;
  /** Cancels it. */
  readonly cancel: AbortController;
  /** Hooks that joined after it started. Missing when it is part of another run, because that one has them. */
  readonly watchers: Set<Watcher> | undefined;
}

export interface ShutdownOptions {
  /** How many milliseconds runs may still take to end by themselves. 5 seconds by default. */
  readonly timeout?: number;
}

/** Half of the 10 seconds that Docker gives a process to stop, so that the other half is left for undoing. */
const defaultTimeout = 5000;

/** The runs of an app that have not ended yet, so that it can stop without leaving work half done. */
export class OpenRuns {
  /** By their ids, which more than one can have. */
  readonly runsById = new Map<string, Set<OpenRun>>();
  private isShutDown = false;

  /**
   * Starts a run, unless the app is stopping. Calls `work` with a signal that also aborts when the app can't wait any longer, and with
   * the hooks that tell those who watch.
   */
  async track<Out>(
    name: string,
    options: StartOptions,
    work: (signal: AbortSignal, watching: Hook | undefined) => Promise<Out>,
  ): Promise<Out> {
    const { id, signal, isPartOfRun } = options;
    if (this.isShutDown && !isPartOfRun) throw new FlowError([name], new Error('the app is shutting down'));
    const cancel = new AbortController();
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    const watchers = isPartOfRun ? undefined : new Set<Watcher>();
    const run = { ...options, ended, cancel, watchers };
    const runsWithId = this.runsById.get(id) ?? new Set();
    this.runsById.set(id, runsWithId.add(run));
    try {
      return await work(
        signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal,
        watchers && passOnTo(watchers),
      );
    } finally {
      runsWithId.delete(run);
      if (runsWithId.size === 0) this.runsById.delete(id);
      end();
    }
  }

  /** Lets hooks join the open run with this id. Returns what makes them leave, or `undefined` if there is no such run. */
  watch(id: string, watcher: Watcher): (() => void) | undefined {
    const joined = [...(this.runsById.get(id) ?? new Set<OpenRun>())].flatMap(({ watchers }) => watchers ?? []);
    if (joined.length === 0) return undefined;
    for (const watchers of joined) watchers.add(watcher);
    return () => {
      for (const watchers of joined) watchers.delete(watcher);
    };
  }

  private allRuns(): OpenRun[] {
    return [...this.runsById.values()].flatMap((runs) => [...runs]);
  }

  async shutdown({ timeout = defaultTimeout }: ShutdownOptions = {}): Promise<void> {
    assertTimerCanWait('timeout', timeout);
    this.isShutDown = true;
    const allEnded = new AbortController();
    void waitFor(this.allRuns()).then(() => allEnded.abort());
    await sleep(timeout, allEnded.signal);

    // A run with a journal is not cancelled, or each deploy would undo it. It carries on when the app starts again.
    const toCancel = this.allRuns().filter(({ canCarryOn }) => !canCarryOn);
    for (const { cancel } of toCancel) cancel.abort(new Error('the app is shutting down'));
    await waitFor(toCancel);
  }
}

const waitFor = (runs: readonly OpenRun[]) => Promise.all(runs.map(({ ended }) => ended));
