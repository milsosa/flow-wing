import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { each, flow } from '../src/index.ts';
import type { EachOptions, Scope, Step } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

/** A flow that only runs one step for each number. */
const forEach = <Out>(step: Step<number, Out>, options?: EachOptions) =>
  flow('f', (list: number[], { run }) => run(each(step, options), list));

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
    const f = forEach(work, { concurrency: 2 });
    expectTypeOf(f).returns.resolves.toEqualTypeOf<number[]>();
    expect(await f([1, 2, 3, 4, 5])).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
    expect(await f([])).toEqual([]);
  });

  it('starts nothing new after a failure and names the item', async () => {
    const seen: number[] = [];
    const step = async (n: number) => {
      seen.push(n);
      if (n === 2) boom();
      await sleep(5);
    };
    expect((await failure(forEach(step, { concurrency: 2 })([1, 2, 3, 4]))).message).toBe('f > each > [1]: boom');
    expect(seen).toEqual([1, 2]);
  });

  it('cancels the others when one fails, and reports the one that failed first', async () => {
    const aborted = vi.fn();
    const step = async (n: number, { signal }: Scope) => {
      if (n === 1) return sleep(2).then(boom);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          aborted();
          reject(new Error('cancelled'));
        });
      });
    };
    expect((await failure(forEach(step)([0, 1]))).message).toBe('f > each > [1]: boom');
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('is cancelled with the run, and names the innermost step', async () => {
    const ignoresSignal = () => sleep(10_000);
    const load = flow('load', (_: number, { run }) => run(ignoresSignal));
    const error = await failure(forEach(load)([1], { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'each', '[0]', 'ignoresSignal']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it.each([0, -1, 1.5, NaN])('rejects concurrency %s', (concurrency) => {
    expect(() => each((n: number) => n, { concurrency })).toThrow(RangeError);
  });
});
