// Flows whose result depends on which step is done first. A restart has to repeat what happened, not race again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { durable } from '../../examples/durable/durable.ts';
import type { Store } from '../../examples/durable/durable.ts';
import { inMemory } from '../../examples/durable/stores.ts';
import { flow, retry, timeout } from '../../src/index.ts';
import type { Scope } from '../../src/index.ts';

type World = {
  readonly work: (name: string, ms: number) => Promise<string>;
  readonly tell: (result: string) => void;
  /** Whether the first failure of `flaky step` was saved. */
  readonly failedBefore: () => boolean;
};
type RaceScope = Scope<World>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** It needs a name, because a function without one is a part of the step that runs it, and isn't saved. */
const step = (name: string, ms: number) =>
  Object.defineProperty((_: unknown, { context }: RaceScope) => context.work(name, ms), 'name', { value: name });
const tell = (result: string, { context }: RaceScope) => context.tell(result);

const race = (name: string, run: (scope: RaceScope) => Promise<string>) =>
  flow<void, World>(name)
    .pipe('race', (_, scope) => run(scope))
    .also(tell)
    .pipe('end', (result) => `${result}!`);

const slow = flow<void, World>('slow').pipe('slow 1', step('slow 1', 3)).pipe('slow 2', step('slow 2', 3));
const flaky = flow<void, World>('flaky').pipe('flaky step', async (_, { context }) => {
  const name = await context.work('flaky step', 1);
  if (!context.failedBefore()) throw new Error('busy');
  return name;
});

const flows = {
  'the slower one is listed first': race('a', ({ run }) =>
    Promise.race([run(slow, undefined), run(step('fast', 2), undefined)]),
  ),
  'nearly at the same time': race('b', ({ run }) =>
    Promise.race([run(step('one', 2), undefined), run(step('two', 2), undefined)]),
  ),
  'against a timer that is not a step': race('c', ({ run }) =>
    Promise.race([run(slow, undefined), sleep(2).then(() => 'timer')]),
  ),
  'in the order they are done': race('d', async ({ run }) => {
    const done: string[] = [];
    await Promise.all([3, 1, 2].map(async (ms) => done.push(await run(step(`${ms} ms`, ms), undefined))));
    return done.join();
  }),
  'with a flow that waits before it tries again': race('e', ({ run }) =>
    Promise.race([run(step('steady', 9), undefined), run(retry(flaky, { attempts: 2, delay: 3 }), undefined)]),
  ),
  'with a loser that has to be undone': race('g', ({ run }) =>
    Promise.race([
      run(step('steady', 5), undefined),
      run(
        retry(flaky.pipe('hold', step('hold', 1), { undo: step('undo hold', 1) }), { attempts: 2, delay: 3 }),
        undefined,
      ),
    ]),
  ),
  'with a time limit around a flow': race('f', ({ run }) => run(timeout(slow, 4), undefined).catch(() => 'too slow')),
};

/** Here a step can take longer or shorter after a restart. Not where a timer that isn't a step is in the race. */
const steady = new Set(['against a timer that is not a step', 'with a time limit around a flow']);

afterEach(() => void vi.useRealTimers());

describe.each(Object.entries(flows))('a race: %s', (name, race) => {
  it('keeps its result after any two crashes', async () => {
    vi.useFakeTimers(); // so that a slow computer doesn't change who wins
    const crashes = Array.from({ length: 144 }, (_, i) => [1 + (i % 12), 1 + Math.floor(i / 12)] as const);
    const oneScenario = async ([first, second]: (typeof crashes)[number]) => {
      const store = inMemory();
      const told: string[] = [];
      let failed = false;
      let runs = 0;
      const start = async (crashAt: number) => {
        let point = 0;
        const run = runs++;
        let die: (death: 'crashed') => void;
        const death = new Promise<'crashed'>((resolve) => (die = resolve));
        const alive = async () => {
          if (++point < crashAt) return;
          die('crashed');
          await new Promise(() => {});
        };
        const world: World = {
          work: async (what, ms) => {
            await sleep(steady.has(name) || run === 0 ? ms : 1 + ((ms * 7 + run * 5 + first + second) % 11));
            await alive();
            return what;
          },
          tell: (result) => void told.push(result),
          failedBefore: () => failed,
        };
        const dying: Store = {
          load: store.load,
          save: async (...args) => {
            await alive();
            await store.save(...args);
            failed ||= args[2].includes('busy');
            await alive();
          },
        };
        return Promise.race([durable(race, dying)('1', undefined, { context: world }), death]);
      };

      const where = `crash at ${first}, then at ${second}`;
      await start(first);
      await start(second);
      const ends = [await start(Infinity), await start(Infinity)];
      expect(new Set(told).size, `${where}: ${told}`).toBe(1); // it never told two different results
      expect(ends, where).toEqual([`${told[0]}!`, `${told[0]}!`]);
    };
    const all = Promise.all(crashes.map(oneScenario));
    all.catch(() => {}); // it's awaited below
    await vi.runAllTimersAsync();
    await all;
  });
});

describe('durable', () => {
  it("carries on when a changed flow doesn't ask for a saved answer", async () => {
    const store = inMemory();
    const start = (names: string[]) => {
      const steps = names.reduce((steps, name) => steps.pipe(name, () => name), flow<unknown>('f'));
      return durable(steps, store, { patience: 20 })('1', undefined, { context: {} });
    };
    await start(['a', 'b', 'c']);
    const changed = flow('f')
      .also('x', () => 'x')
      .pipe('c', () => 'new c');
    // `c` got another input than before, which is a reason to stop. `a` and `b` being gone is not.
    await expect(durable(changed, store, { patience: 20 })('1', undefined, { context: {} })).rejects.toThrow(
      '"f > c" got',
    );
    await expect(
      durable(
        flow('f').also('a', () => 'a'),
        store,
        { patience: 20 },
      )('1', undefined, { context: {} }),
    ).resolves.toBe(undefined);
    await expect(
      durable(
        flow('f').also('x', () => 'x'),
        store,
        { patience: 20 },
      )('1', undefined, { context: {} }),
    ).resolves.toBe(undefined);
  });

  it('ends a run again that its caller had cancelled', async () => {
    const store = inMemory();
    const steps = flow('f').pipe('slow', () => sleep(5000));
    const cancelled = { context: {}, signal: AbortSignal.timeout(5) };
    await expect(durable(steps, store)('1', undefined, cancelled)).rejects.toThrow('f > slow');
    await expect(durable(steps, store)('1', undefined, { context: {} })).rejects.toThrow('f > slow');
  });
});
