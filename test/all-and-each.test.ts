import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { all, each, flow } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

describe('all', () => {
  it('collects the results by key', async () => {
    const object = flow<number>().pipe(all({ text: (n) => `${n}`, double: async (n) => n * 2 }));
    expectTypeOf(object).returns.resolves.toEqualTypeOf<{ text: string; double: number }>();
    expect(await object(2)).toEqual({ text: '2', double: 4 });
  });

  // Checked by `npm run typecheck`: the result is always an object, so an array must not compile.
  it('only takes an object', () => {
    // @ts-expect-error an array of steps has no names for the results
    flow<number>().pipe(all([(n: number) => n]));
  });

  it('keeps key order whatever finishes first', async () => {
    const f = flow().pipe(all({ slow: () => sleep(10), fast: () => 1 }));
    expect(Object.keys(await f())).toEqual(['slow', 'fast']);
  });

  it('reports the first failure and aborts the siblings', async () => {
    const aborted = vi.fn();
    const f = flow('f').pipe(
      all({
        waits: (_: void, { signal }) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              aborted();
              reject(new Error('sibling'));
            });
          }),
        fails: async () => {
          await sleep(2);
          boom();
        },
      }),
    );
    expect((await failure(f())).path).toEqual(['f', 'all', 'fails']);
    expect(aborted).toHaveBeenCalledOnce();
  });
});

describe('each', () => {
  it('keeps the order and respects concurrency', async () => {
    let running = 0;
    let peak = 0;
    const work = async (n: number) => {
      peak = Math.max(peak, ++running);
      await sleep(6 - n);
      running--;
      return n * 10;
    };
    const f = flow<number[]>().pipe(each(work, { concurrency: 2 }));
    expectTypeOf(f).returns.resolves.toEqualTypeOf<number[]>();
    expect(await f([1, 2, 3, 4, 5])).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
    expect(await f([])).toEqual([]);
  });

  it('starts nothing new after a failure and names the item', async () => {
    const seen: number[] = [];
    const f = flow<number[]>('f').pipe(
      each(
        (n) => {
          seen.push(n);
          if (n === 2) boom();
        },
        { concurrency: 1 },
      ),
    );
    expect((await failure(f([1, 2, 3]))).message).toBe('f > each > [1]: boom');
    expect(seen).toEqual([1, 2]);
  });

  it.each([0, -1, 1.5, NaN])('rejects concurrency %s', (concurrency) => {
    expect(() => each((n: number) => n, { concurrency })).toThrow(RangeError);
    expect(() => all({}, { concurrency })).toThrow(RangeError);
  });
});

describe('cancelling', () => {
  it('reaches steps inside all and each', async () => {
    const signal = AbortSignal.timeout(5);
    const wait = (_: number, scope: { signal: AbortSignal }) =>
      new Promise<void>((_resolve, reject) => {
        scope.signal.addEventListener('abort', () => reject(scope.signal.reason));
      });
    const error = await failure(flow<number[]>().pipe(each(wait))([1, 2], { signal }));
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('names the innermost step', async () => {
    const f = flow('f').pipe(all({ a: flow('a').pipe('deaf', () => sleep(10_000)) }));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'all', 'a', 'deaf']);
  });
});
