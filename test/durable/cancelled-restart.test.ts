// The first process did a, b and c, and died. The one that carries on is cancelled.
import { expect, it } from 'vitest';
import { durable } from '../../examples/durable/durable.ts';
import { inMemory } from '../../examples/durable/stores.ts';
import { flow } from '../../src/index.ts';
import type { Scope } from '../../src/index.ts';
import { failure, sleep } from '../helpers.ts';

const setup = async () => {
  const undone: string[] = [];
  const undo = (_: void, { path, output }: Scope & { output: string | undefined }) =>
    void undone.push(`${path.at(-1)}: ${output}`);
  const trip = (ship: () => unknown) =>
    flow('trip')
      .also('a', () => 'did a', { undo })
      .also('b', () => 'did b', { undo })
      .also('c', () => 'did c', { undo })
      .pipe('ship', ship);
  const store = inMemory();
  const start = (ship: () => unknown, signal = new AbortController().signal) =>
    durable(trip(ship), store, { patience: 20 })('1', undefined, { context: {}, signal });
  void start(() => new Promise(() => {})); // the process dies here
  await sleep(20);
  return { undone, start };
};

it('undoes what the first process did, with its outputs, whenever it is cancelled', async () => {
  for (let turns = 1; turns <= 6; turns++) {
    const { undone, start } = await setup();
    const stop = new AbortController();
    const run = failure(start(() => sleep(1000), stop.signal));
    for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
    stop.abort(new Error('left'));
    await run;
    expect(undone, `after ${turns} turns`).toEqual(['undo c: did c', 'undo b: did b', 'undo a: did a']);
  }
});

it('can still carry on later if it was cancelled before it began', async () => {
  const { undone, start } = await setup();
  await failure(start(() => 'shipped', AbortSignal.abort(new Error('left'))));
  expect(await start(() => 'shipped')).toBe('shipped');
  expect(undone).toEqual([]);
});
