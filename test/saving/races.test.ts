// Flows whose result depends on which step ends first. After a crash they have to repeat what happened, not race again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flow, withUndo } from '../../src/index.ts';
import type { FlowScope, Scope } from '../../src/index.ts';
import { sleep } from '../helpers.ts';
import { SavedRun, runAgain } from './run-again.ts';

interface World {
  readonly work: (name: string, ms: number) => Promise<string>;
  readonly tell: (result: string) => void;
  /** Whether the first failure of `flakyStep` was saved. */
  readonly failedBefore: () => boolean;
}
type RaceScope = FlowScope<World>;

const step = (name: string, ms: number) =>
  Object.defineProperty((_: void, { context }: Scope<World>) => context.work(name, ms), 'name', { value: name });
const tell = (result: string, { context }: Scope<World>) => context.tell(result);

const race = (code: (scope: RaceScope) => Promise<string>) =>
  flow('race', async (_: void, scope: RaceScope) => {
    const result = await code(scope);
    await scope.run(tell, result);
    return `${result}!`;
  });

const slow = flow('slow', async (_: void, { run }: RaceScope) => {
  await run(step('slow 1', 3));
  return run(step('slow 2', 3));
});
async function flakyStep(_: void, { context }: Scope<World>) {
  const name = await context.work('flaky step', 1);
  if (!context.failedBefore()) throw new Error('busy');
  return name;
}
const flaky = flow('flaky', (_: void, { run }: RaceScope) => run(flakyStep));
const holding = flow('holding', async (_: void, { run }: RaceScope) => {
  await run(flakyStep);
  return run(withUndo(step('hold', 1), step('release', 1)));
});
const twoAttempts = { retry: { attempts: 2, delay: 3 } };

const flows = {
  'the slower one is listed first': race(({ run }) => Promise.race([run(slow), run(step('fast', 2))])),
  'nearly at the same time': race(({ run }) => Promise.race([run(step('one', 2)), run(step('two', 2))])),
  'against a timer that is not a step': race(({ run }) => Promise.race([run(slow), sleep(2).then(() => 'timer')])),
  'in the order in which they end': race(async ({ run }) => {
    const done: string[] = [];
    await Promise.all([3, 1, 2].map(async (ms) => done.push(await run(step(`${ms} ms`, ms)))));
    return done.join();
  }),
  'with a flow that waits before it tries again': race(({ run }) =>
    Promise.race([run(step('steady', 9)), run(flaky, undefined, twoAttempts)]),
  ),
  'with a loser that has to be undone': race(({ run }) =>
    Promise.race([run(step('steady', 5)), run(holding, undefined, twoAttempts)]),
  ),
  'with a time limit around a flow': race(({ run }) => run(slow, undefined, { timeout: 4 }).catch(() => 'too slow')),
};

/** Elsewhere a step can take longer or shorter after a restart. Not where a timer that isn't a step is in the race. */
const fixedTimes = new Set(['against a timer that is not a step', 'with a time limit around a flow']);

afterEach(() => void vi.useRealTimers());

describe.each(Object.entries(flows))('a race: %s', (name, start) => {
  it('keeps its result after any two crashes', async () => {
    vi.useFakeTimers(); // so that a slow computer doesn't change who wins
    const crashes = Array.from({ length: 144 }, (_, i) => [1 + (i % 12), 1 + Math.floor(i / 12)] as const);

    const scenario = async ([first, second]: (typeof crashes)[number]) => {
      const savedRun = new SavedRun();
      const told: string[] = [];
      let failed = false;
      let runs = 0;
      const process = (crashAt: number) => {
        let points = 0;
        const run = runs++;
        let die: (death: 'crashed') => void;
        const death = new Promise<'crashed'>((resolve) => (die = resolve));
        const alive = async () => {
          if (++points < crashAt) return;
          die('crashed');
          await new Promise(() => {});
        };
        const context: World = {
          work: async (what, ms) => {
            await sleep(fixedTimes.has(name) || run === 0 ? ms : 1 + ((ms * 7 + run * 5 + first + second) % 11));
            await alive();
            return what;
          },
          tell: (result) => void told.push(result),
          failedBefore: () => failed,
        };
        const save = async (entry: string) => {
          await alive();
          await savedRun.save(entry);
          failed ||= entry.includes('busy');
          await alive();
        };
        return Promise.race([runAgain(start, undefined, { context }, { entries: [...savedRun.entries], save }), death]);
      };

      const where = `crash at ${first}, then at ${second}`;
      await process(first);
      await process(second);
      const ends = [await process(Infinity), await process(Infinity)];
      expect(new Set(told).size, `${where}: ${told}`).toBe(1); // it never told two different results
      expect(ends, where).toEqual([`${told[0]}!`, `${told[0]}!`]);
    };
    const all = Promise.all(crashes.map(scenario));
    all.catch(() => {}); // it's awaited below
    await vi.runAllTimersAsync();
    await all;
  });
});
