import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { all, asResult, each, flow, retry, timeout, withUndo, wrap } from '../src/index.ts';
import type { FlowError, Step } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

const fail = (message: string) => () => Promise.reject(new Error(message));
const undoMessages = (error: FlowError) => error.undoErrors.map(({ message }) => message.split(': ').at(-1));

/** Charges, then does `next`. The refund always fails, so the money is still gone. */
const pay = <Out>(next: () => Out) =>
  flow('pay')
    .also(
      'charge',
      withUndo(() => {}, fail('refund failed')),
    )
    .pipe('next', next);

describe('wrap', () => {
  const cached = <Out>(step: Step<string, Out>, cache = new Map<string, Awaited<Out>>()) =>
    wrap(step, async (key, _, call) => {
      if (!cache.has(key)) cache.set(key, await call());
      return cache.get(key)!;
    });

  it('decides whether to run the step, and keeps its name and types', async () => {
    const loadUser = vi.fn(async (id: string) => ({ id }));
    const f = flow<string>('f').pipe('load', cached(loadUser));
    expectTypeOf(f).returns.resolves.toEqualTypeOf<{ id: string }>();

    for (let i = 0; i < 2; i++) expect(await f('ana')).toEqual({ id: 'ana' });
    expect(loadUser).toHaveBeenCalledTimes(1);
    expect(cached(boom).name).toBe('boom');
  });

  it('stops when the run is cancelled, even if the wrapper hangs', async () => {
    const hangs = wrap(boom, () => new Promise<never>(() => {}));
    const error = await failure(flow('f').pipe(hangs)(undefined, { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'boom']);
  });

  it('waits for the step inside to undo its work before it rejects', async () => {
    const log: string[] = [];
    const inner = flow('inner')
      .also(
        'a',
        withUndo(
          () => void log.push('a'),
          () => sleep(5).then(() => log.push('undo a')),
        ),
      )
      .pipe('slow', () => sleep(10_000));
    await failure(flow().pipe(wrap(inner, (_, __, call) => call()))(undefined, { signal: AbortSignal.timeout(5) }));
    expect(log).toEqual(['a', 'undo a']);
  });

  it('adds a signal given to call() to the one of the run', async () => {
    const slow = wrap(
      () => sleep(500),
      (_, __, call) => call(AbortSignal.timeout(5000)),
    );
    const start = performance.now();
    await failure(flow('f').pipe(slow)(undefined, { signal: AbortSignal.timeout(20) }));
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('asResult', () => {
  it('turns failures into values', async () => {
    const f = flow<number[]>('f').pipe(each(asResult((n) => (n === 2 ? boom() : n))));
    const [one, two] = await f([1, 2]);
    expect(one).toEqual({ ok: true, value: 1 });
    expect(two).toMatchObject({ ok: false, error: { path: ['f', 'each', '[1]'] } });
  });

  it('does not hide a cancelled run', async () => {
    const controller = new AbortController();
    const after = vi.fn();
    const f = flow()
      .pipe(asResult(() => controller.abort(new Error('stop')) ?? boom()))
      .pipe(after);
    expect((await failure(f(undefined, { signal: controller.signal }))).cause).toMatchObject({ message: 'stop' });
    expect(after).not.toHaveBeenCalled();
  });

  it('keeps the failed undos of an error that is thrown again', async () => {
    const f = flow('f')
      .pipe(asResult(pay(fail('no courier'))))
      .pipe('answer', (result) => {
        if (!result.ok) throw result.error;
      });
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });
});

describe('retry', () => {
  /** Fails with each error in turn, then returns 'done'. */
  const failing = (...errors: Error[]) =>
    vi.fn<(input: string) => Promise<string>>(async () => {
      const error = errors.shift();
      if (error) throw error;
      return 'done';
    });

  it('runs the step again with the same input until it works', async () => {
    const step = failing(new Error('1'), new Error('2'));
    const f = flow<string>().pipe(retry(step, { attempts: 3 }));
    expectTypeOf(f).returns.resolves.toEqualTypeOf<string>();
    expect(await f('in')).toBe('done');
    expect(step.mock.calls.map(([input]) => input)).toEqual(['in', 'in', 'in']);
  });

  it('gives up with the last error', async () => {
    const step = failing(new Error('1'), new Error('2'), new Error('3'));
    const f = flow<string>('f').pipe(retry(flow<string>('load').pipe('get', step), { attempts: 2 }));
    expect((await failure(f('in'))).message).toBe('f > load > get: 2');
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('only retries failures that pass `shouldRetry`', async () => {
    const step = failing(new TypeError('try again'), new Error('final'));
    const f = flow<string>().pipe(retry(step, { attempts: 5, shouldRetry: ({ cause }) => cause instanceof TypeError }));
    expect((await failure(f('in'))).cause).toMatchObject({ message: 'final' });
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('waits between attempts, and passes the number of failures to `delay`', async () => {
    const delay = vi.fn((failures: number) => failures * 10);
    const start = performance.now();
    await flow<string>().pipe(retry(failing(new Error('1'), new Error('2')), { attempts: 3, delay }))('in');
    expect(delay.mock.calls).toEqual([[1], [2]]);
    expect(performance.now() - start).toBeGreaterThan(25);
  });

  it('stops waiting when the run is cancelled', async () => {
    const step = failing(new Error('1'));
    const f = flow<string>().pipe(retry(step, { attempts: 2, delay: 60_000 }));
    const error = await failure(f('in', { signal: AbortSignal.timeout(5) }));
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
    expect(step).toHaveBeenCalledOnce();
  });

  it.each([0, 1.5, Infinity, NaN])('rejects %s attempts', (attempts) => {
    expect(() => retry(() => 1, { attempts })).toThrow(RangeError);
  });

  it('refuses a delay that is too long for a timer when the step is made', () => {
    expect(() => retry(boom, { attempts: 2, delay: 2 ** 31 })).toThrow(RangeError);
  });

  it('still tells why the step failed when `delay` returns too much', async () => {
    const f = flow('f').pipe(retry(boom, { attempts: 2, delay: () => 2 ** 31 }));
    const { cause } = await failure(f());
    expect(cause).toBeInstanceOf(RangeError);
    expect(cause).toMatchObject({ cause: { path: ['f', 'boom'], cause: { message: 'boom' } } });
  });

  it('undoes each failed try of a retried flow', async () => {
    const log: string[] = [];
    const order = flow<number>('order').also(
      'charge',
      withUndo(
        () => log.push('charge'),
        () => log.push('refund'),
      ),
    );
    let calls = 0;
    const f = order.pipe('ship', (n) => (++calls === 1 ? boom() : n));
    await flow<number>().pipe(retry(f, { attempts: 2 }))(1);
    expect(log).toEqual(['charge', 'refund', 'charge']);
  });

  // Another try would charge the card twice.
  it('stops trying when an undo failed, and reports it', async () => {
    let tries = 0;
    const f = flow('f').pipe(
      retry(
        pay(() => (++tries === 1 ? fail('no courier')() : 'shipped')),
        { attempts: 2 },
      ),
    );
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });
});

describe('timeout', () => {
  it('fails only the slow step, so the flow can carry on or retry', async () => {
    let calls = 0;
    const slowOnce = async (n: number) => {
      if (++calls === 1) await sleep(10_000);
      return n * 2;
    };
    const f = flow<number>().pipe(retry(timeout(slowOnce, 10), { attempts: 2 }));
    expectTypeOf(f).returns.resolves.toEqualTypeOf<number>();
    expect(await f(2)).toBe(4);
  });

  it('says where and how long', async () => {
    const f = flow('f').pipe(
      timeout(
        flow('load').pipe('get', () => sleep(10_000)),
        5,
      ),
    );
    expect((await failure(f())).message).toBe('f > load > get: took longer than 5 ms');
  });

  it('aborts the signal of the step', async () => {
    const aborted = vi.fn();
    const listen = (_: void, { signal }: { signal: AbortSignal }) => {
      signal.addEventListener('abort', aborted);
      return sleep(10_000);
    };
    await failure(flow().pipe(timeout(listen, 5))());
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('undoes the step that took too long, because it may have done its work', async () => {
    const undo = vi.fn();
    const charge = timeout(() => sleep(10_000), 5);
    await failure(flow<number>().pipe('charge', withUndo(charge, undo))(7));
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({ output: undefined }));
  });

  it('limits thenables, such as Knex and Drizzle queries, like promises', async () => {
    const query = () => ({ then: (resolve: (row: string) => void) => void setTimeout(resolve, 500, 'row') });
    const start = performance.now();
    await failure(flow('f').pipe(timeout(query, 20))());
    expect(performance.now() - start).toBeLessThan(200);
  });

  // Node can't wait longer than 2^31 - 1 ms (24.8 days), and then waits 1 ms. The same goes for the delay of retry().
  it('never turns a very long limit into a very short one', async () => {
    const run = async () => flow('f').pipe(timeout(() => sleep(20).then(() => 'fine'), 2 ** 31))();
    await expect(run().catch((e: unknown) => (e instanceof RangeError ? 'fine' : e))).resolves.toBe('fine');
  });
});

describe('combined', () => {
  it('names the innermost step, however the pieces are combined', async () => {
    const deaf = flow<unknown>('deaf')
      .pipe('first', () => sleep(1))
      .pipe('second', () => sleep(10_000));
    const f = flow('f').pipe('route', async (_, { run }) => {
      await sleep(1);
      await run(all({ a: retry(asResult(timeout(deaf, 9_000)), { attempts: 2 }) }), undefined);
    });
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(30) }));
    expect(error.path).toEqual(['f', 'route', 'all', 'a', 'second']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });
});

describe('what a failed step had finished is undone', () => {
  /** Holds offers. The hotel is full the first time. */
  const setup = () => {
    const log: string[] = [];
    let full = true;
    const hold = async (offer: string) => {
      if (offer === 'hotel') await sleep(5);
      if (offer === 'hotel' && full) {
        full = false;
        throw new Error('full');
      }
      log.push(`hold ${offer}`);
    };
    const release = (offer: string) => log.push(`release ${offer}`);
    return { log, holdOffer: flow<string>('holdOffer').also(withUndo(hold, release)) };
  };

  it('before `asResult` carries on', async () => {
    const { log, holdOffer } = setup();
    await flow<string[]>().pipe(asResult(each(holdOffer)))(['flight', 'hotel']);
    expect(log).toEqual(['hold flight', 'release hotel', 'release flight']);
  });

  it('before `retry` tries again', async () => {
    const { log, holdOffer } = setup();
    await flow<string[]>().pipe(retry(each(holdOffer), { attempts: 2 }))(['flight', 'hotel']);
    expect(log).toEqual(['hold flight', 'release hotel', 'release flight', 'hold flight', 'hold hotel']);
  });

  it('when `timeout` stops it', async () => {
    const { log, holdOffer } = setup();
    const slow: Step<string, Promise<void>> = async (offer, { run }) => {
      await run(holdOffer, offer);
      await sleep(10_000);
    };
    await flow<string>().pipe(asResult(timeout(slow, 20)))('flight');
    expect(log).toEqual(['hold flight', 'release flight']);
  });
});
