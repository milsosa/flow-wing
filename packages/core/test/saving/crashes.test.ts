// Stops a run at every point, up to twice, and starts it again. It has to end as if nothing had happened.
import { describe, expect, it } from 'vitest';
import { createFlow, withUndo } from '../../src/index.ts';
import type { FlowScope, Scope } from '../../src/index.ts';
import { SavedRun, runAgain } from './run-again.ts';

/** The services of a travel agency. Every call can be repeated. */
type Agency = (what: string) => Promise<string>;
const call = (name: string) => {
  const step = (_: void, { context }: Scope<Agency>) => context(name);
  return Object.defineProperty(step, 'name', { value: name });
};
const bookFlight = withUndo(call('book flight'), call('cancel flight'));
const bookHotel = withUndo(call('book hotel'), call('cancel hotel'));
const pay = withUndo(call('charge'), call('refund'));
const sendTickets = call('send tickets');

const flow = createFlow({ retry: { attempts: 2, delay: 0 } });
const bookBoth = flow('bookBoth', (_, { run }: FlowScope<Agency>) => Promise.all([run(bookFlight), run(bookHotel)]));
const bookTrip = flow('bookTrip', async (_, { run }: FlowScope<Agency>) => {
  await run(bookBoth);
  await run(pay);
  return run(sendTickets);
});

/** What the outside world looks like. It outlives a crash, as the saved run does. */
class World {
  readonly calls: string[] = [];
  readonly state = new Map<string, string>();
  readonly savedRun = new SavedRun();
  readonly refused: string;

  constructor(refused: string) {
    this.refused = refused;
  }

  /** One process, which dies at its `crashAt`-th point. From then on, nothing in it happens any more. */
  async run(crashAt = Infinity) {
    let points = 0;
    let die: (death: 'crashed') => void;
    const death = new Promise<'crashed'>((resolve) => (die = resolve));
    const alive = async () => {
      if (++points < crashAt) return;
      die('crashed');
      await new Promise(() => {});
    };
    const context: Agency = async (what) => {
      await alive();
      this.calls.push(what);
      if (what === this.refused) throw new Error(`${what} refused`);
      const thing = what.replace(/^(book|cancel) |^refund$|^charge$/, '') || 'card';
      this.state.set(thing, /cancel|refund/.test(what) ? 'undone' : 'done');
      await alive();
      return `${what} ok`;
    };
    const { entries } = this.savedRun;
    const save = async (entry: string) => {
      await alive();
      await this.savedRun.save(entry);
      await alive();
    };
    const ended = runAgain(bookTrip, undefined, { context }, { entries: [...entries], save }).catch(
      (error: Error) => error.message,
    );
    return { result: await Promise.race([ended, death]), points };
  }
}

describe.each(['nothing', 'book flight', 'book hotel', 'charge', 'send tickets'])(
  'a trip where %s is refused',
  (refused) => {
    // Thousands of runs, so it may take a while.
    it('ends the same after any two crashes, and repeats only what was not saved', { timeout: 60_000 }, async () => {
      const calm = new World(refused);
      const { result, points } = await calm.run();
      expect(result).toMatch(refused === 'nothing' ? 'send tickets ok' : `${refused} refused`);

      for (let first = 1; first <= points; first++) {
        for (let second = 1; second <= points + 1; second++) {
          const world = new World(refused);
          const where = `crash at ${first}, then at ${second}`;
          expect((await world.run(first)).result, where).toBe('crashed');
          const again = await world.run(second);

          expect((await world.run()).result, where).toBe(result);
          expect([...world.state].sort(), where).toEqual([...calm.state].sort());
          // Two steps run at once at most, each with two tries, so a crash can lose the work of four calls.
          const repeats = world.calls.length - calm.calls.length;
          expect(repeats, where).toBeLessThanOrEqual(again.result === 'crashed' ? 8 : 4);

          // Once it's all saved, running it again calls nothing.
          const { length } = world.calls;
          await world.run();
          expect(world.calls, where).toHaveLength(length);
        }
      }
    });
  },
);
