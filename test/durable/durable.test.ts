// Kills a durable flow at every point, up to twice, and starts it again. It has to end as if nothing had happened.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { durable } from '../../examples/durable/durable.ts';
import type { Store } from '../../examples/durable/durable.ts';
import { inMemory, sqlite } from '../../examples/durable/stores.ts';
import { bookTrip } from '../../examples/durable/trip.ts';
import type { Agency } from '../../examples/durable/trip.ts';
import { flow, settle } from '../../src/index.ts';

const trip = { id: '7', city: 'Lisbon' };
const refusals = ['none', 'book flight', 'book hotel', 'charge', 'send tickets'] as const;

/** What the outside world looks like. It survives crashes, as the store does. */
class World {
  readonly log: string[] = [];
  readonly state = new Map<string, 'done' | 'undone'>();
  readonly store = inMemory();
  readonly refused: string;

  constructor(refused: string) {
    this.refused = refused;
  }

  /** One process, which dies at its `crashAt`-th point. From then on, nothing in it happens any more. */
  async run(crashAt = Infinity) {
    let point = 0;
    let die: (death: 'crashed') => void;
    const death = new Promise<'crashed'>((resolve) => (die = resolve));
    const alive = async () => {
      await Promise.resolve();
      if (++point < crashAt) return;
      die('crashed');
      await new Promise(() => {});
    };
    const act = async <T>(what: string, thing: string, to: 'done' | 'undone', answer: T) => {
      await alive();
      this.log.push(what);
      if (what === this.refused) throw new Error(`${what} refused`);
      this.state.set(thing, to);
      await alive();
      return answer;
    };
    const agency: Agency = {
      book: (what, id) => act(`book ${what}`, what, 'done', `${what}-${id}`),
      cancel: (what) => act(`cancel ${what}`, what, 'undone', undefined),
      charge: () => act('charge', 'card', 'done', undefined),
      refund: () => act('refund', 'card', 'undone', undefined),
      sendTickets: (id) => act('send tickets', 'tickets', 'done', `TICKETS-${id}`),
    };
    const store: Store = {
      load: this.store.load,
      save: async (...args) => {
        await alive();
        await this.store.save(...args);
        await alive();
      },
    };
    const ended = durable(bookTrip, store)('trip-7', trip, { context: agency }).then(
      (tickets) => tickets,
      (error: Error) => error.message,
    );
    return { result: await Promise.race([ended, death]), points: point };
  }
}

describe.each(refusals)('a trip where this is refused: %s', (refused) => {
  it('ends the same after any two crashes, and repeats only what was not saved', async () => {
    const calm = new World(refused);
    const { result, points } = await calm.run();
    let crashes = 0;

    for (let first = 1; first <= points; first++) {
      for (let second = 1; second <= points + 1; second++) {
        const world = new World(refused);
        const where = `crash at ${first}, then at ${second}`;
        expect((await world.run(first)).result, where).toBe('crashed');
        crashes++;
        const again = await world.run(second);
        if (again.result === 'crashed') crashes++;

        expect((await world.run()).result, where).toBe(result);
        expect([...world.state].sort(), where).toEqual([...calm.state].sort());
        // Two steps run at once at most, so each crash can lose two answers.
        const repeats = world.log.length - calm.log.length;
        expect(repeats, where).toBeLessThanOrEqual(again.result === 'crashed' ? 4 : 2);

        // Once it's all saved, running it again does nothing.
        const { length } = world.log;
        await world.run();
        expect(world.log, where).toHaveLength(length);
      }
    }
    expect(crashes).toBeGreaterThan(points);
  });
});

describe('durable', () => {
  const failing = (store: Store, failAt: number): Store => {
    let saves = 0;
    return {
      load: store.load,
      save: async (...args) => {
        if (++saves === failAt) throw new Error('database down');
        await store.save(...args);
      },
    };
  };

  it("stops without undoing when it can't save, and carries on later", async () => {
    for (let failAt = 1; failAt <= 4; failAt++) {
      const calls: string[] = [];
      const step = (name: string) => () => void calls.push(name);
      const steps = flow('trip')
        .also('a', step('a'), { undo: step('undo a') })
        .also('b', step('b'), { undo: step('undo b') })
        .also('c', settle(step('c')))
        .pipe('d', () => 'end');
      const store = inMemory();

      await expect(durable(steps, failing(store, failAt))('1', undefined, { context: {} })).rejects.toThrow(
        'database down',
      );
      await expect(durable(steps, store)('1', undefined, { context: {} })).resolves.toBe('end');
      expect(calls.filter((call) => call.startsWith('undo'))).toEqual([]);
    }
  });

  it('tells apart the calls of one step in a loop', async () => {
    const double = vi.fn((n: number) => n * 2);
    const loop = flow<number>('loop').pipe('three times', async (n, { run }) => {
      for (let i = 0; i < 3; i++) n = await run(double, n);
      return n;
    });
    const store = inMemory();
    for (let i = 0; i < 2; i++) expect(await durable(loop, store)('1', 1, { context: {} })).toBe(8);
    expect(double).toHaveBeenCalledTimes(3);
  });

  it('refuses to mix two inputs in one run', async () => {
    const store = inMemory();
    const steps = flow<number>('steps').pipe('half', (n) => n / 2);
    await durable(steps, store)('1', 4, { context: {} });
    await expect(durable(steps, store)('1', 6, { context: {} })).rejects.toThrow('"steps > half" got another input');
  });

  it('restores an error that was turned into a value', async () => {
    const store = inMemory();
    const steps = flow('steps').pipe(
      'try',
      settle(() => Promise.reject(new RangeError('too far'))),
    );
    for (let i = 0; i < 2; i++) {
      const result = await durable(steps, store)('1', undefined, { context: {} });
      expect(result).toMatchObject({ ok: false, error: { path: ['steps', 'try'], cause: { name: 'RangeError' } } });
    }
  });

  it('keeps answers in a SQLite file', async () => {
    const file = `file:durable-${process.pid}?mode=memory&cache=shared`;
    const other = new DatabaseSync(file); // keeps the shared database open
    await sqlite(file).save('1', 'a', '{"ok":true}');
    await sqlite(file).save('1', 'B', '{"ok":false}');
    // In the order they were saved, not in alphabetical order.
    expect([...(await sqlite(file).load('1'))]).toEqual([
      ['a', '{"ok":true}'],
      ['B', '{"ok":false}'],
    ]);
    expect(await sqlite(file).load('2')).toEqual(new Map());
    other.close();
  });
});
