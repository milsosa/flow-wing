// A small stand-in for a platform that carries on after a crash. It saves the outputs in the order in which the steps ended,
// and gives them back in that order, so that a race ends the same way again.

import type { Flow, RunOptions, SaveWith } from '../../src/index.ts';

/** How a step ended, and how many had started by then. */
interface SavedStep {
  readonly name: string;
  readonly started: number;
  readonly value?: unknown;
  readonly error?: string;
}

/** What is saved of one run. It outlives a crash. */
export class Journal {
  readonly entries: string[] = [];
  async save(entry: string) {
    this.entries.push(entry);
  }
}

/** Starts a run, or carries on with it. */
export async function runAgain<In, Out, Context>(
  start: Flow<In, Out, Context>,
  input: In,
  options: Omit<RunOptions<Context>, 'saveWith'>,
  { entries, save }: { entries: readonly string[]; save: (entry: string) => Promise<void> },
): Promise<Out> {
  const earlier = entries.map((entry) => JSON.parse(entry) as SavedStep);
  const turns = new Turns(earlier);
  const byName = new Map(earlier.map((saved) => [saved.name, saved]));

  const saveWith: SaveWith = async (name, work) => {
    turns.start();
    let saved = byName.get(name);
    if (saved) {
      await turns.take(name, async () => {});
    } else {
      const outcome = await work().then(
        (value) => ({ value }),
        (error: Error) => ({ error: error.message }),
      );
      await turns.take(name, async (started) => {
        const text = JSON.stringify({ name, started, ...outcome });
        await save(text);
        saved = JSON.parse(text) as SavedStep; // as it will come back
      });
    }
    if (saved?.error !== undefined) throw new Error(saved.error);
    return saved?.value;
  };
  return start(input, { ...options, saveWith });
}

/** Lets steps end one at a time: first those of the earlier run, when as many have started as then, and then the others. */
class Turns {
  private readonly waiting = new Map<string, () => void>();
  private readonly earlier: SavedStep[];
  private started = 0;
  private free = true;

  constructor(earlier: readonly SavedStep[]) {
    this.earlier = [...earlier];
  }

  start() {
    this.started++;
    this.next();
  }

  async take(name: string, work: (started: number) => Promise<void>) {
    await new Promise<void>((resolve) => {
      this.waiting.set(name, resolve);
      this.next();
    });
    await work(this.started);
    // Give the flow the time to do what follows from this output.
    setImmediate(() => {
      this.free = true;
      this.next();
    });
  }

  private next() {
    const name = this.earlier[0]?.name ?? this.waiting.keys().next().value;
    const letItEnd = name !== undefined && this.waiting.get(name);
    if (!this.free || !letItEnd || this.started < (this.earlier[0]?.started ?? 0)) return;
    this.free = false;
    this.waiting.delete(name);
    this.earlier.shift();
    letItEnd();
  }
}
