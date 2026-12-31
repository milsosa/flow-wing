// Records when each step of a real run starts and ends, so that a picture can't show something that isn't true.
import { vi } from 'vitest';

export interface Mark {
  readonly lane: string;
  readonly from: number;
  to: number;
  look: 'done' | 'failed' | 'undone';
  /** Shown at the end of the mark: what the step returned, or why it failed. */
  text?: string | undefined;
}

interface Act {
  readonly text?: string;
  readonly fails?: string;
  readonly undoes?: boolean;
  readonly signal?: AbortSignal;
}

export class Film {
  readonly marks: Mark[] = [];
  private start = 0;

  get now() {
    return Date.now() - this.start;
  }

  /** The names of the steps, in the order they first started. */
  get lanes() {
    return [...new Set(this.marks.map(({ lane }) => lane))];
  }

  get end() {
    return Math.max(...this.marks.map(({ to }) => to));
  }

  /** Works for `ms`, and then ends or fails. A time limit cuts it short. */
  async act(lane: string, ms: number, { text, fails, undoes = false, signal }: Act = {}): Promise<void> {
    const mark: Mark = { lane, from: this.now, to: Infinity, look: undoes ? 'undone' : 'done', text };
    this.marks.push(mark);
    const fail = (why: string) => Object.assign(mark, { to: this.now, look: 'failed', text: why });

    const timedOut = await new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), ms);
      signal?.addEventListener('abort', () => resolve(true));
    });
    if (timedOut) fail('timed out');
    else if (fails) fail(fails);
    else mark.to = this.now;
    if (timedOut || fails) throw new Error(mark.text);
  }

  /** Simulates the time, so that every recording is the same. */
  async record(run: () => Promise<unknown>) {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    this.start = Date.now();
    const done = run();
    await vi.runAllTimersAsync();
    await done;
    vi.useRealTimers();
    vi.restoreAllMocks();
    return this;
  }
}
