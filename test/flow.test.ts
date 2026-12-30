import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { all, each, flow, FlowError, retry, settle, timeout, wrap } from '../src/index.ts';
import type { Engine, Flow, Hooks, Step, StepInfo } from '../src/index.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const boom = () => {
  throw new Error('boom');
};
const failure = async (promise: Promise<unknown>): Promise<FlowError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(FlowError);
  return error as FlowError;
};

describe('flow', () => {
  it('passes each output to the next step, sync or async, and infers the types', async () => {
    const f = flow<string>('length')
      .pipe((s) => s.trim())
      .pipe(async (s) => s.length)
      .pipe((n) => ({ n }));
    expectTypeOf(f).toEqualTypeOf<Flow<string, { n: number }>>();
    expect(await f('  abc ')).toEqual({ n: 3 });
  });

  it('returns its input when empty and needs no input by default', async () => {
    expect(await flow<number>()(1)).toBe(1);
    expect(await flow().pipe(() => 2)()).toBe(2);
  });

  it('accepts steps that return nothing', async () => {
    const f = flow<number>().pipe(() => {});
    expectTypeOf(f).returns.resolves.toEqualTypeOf<void>();
    expect(await f(1)).toBeUndefined();
  });

  it('does not change a flow when piping from it', async () => {
    const base = flow<number>().pipe((n) => n + 1);
    const double = base.pipe((n) => n * 2);
    const text = base.pipe((n) => `${n}`);
    expect([await base(1), await double(1), await text(1)]).toEqual([2, 4, '2']);
  });

  it('shares one context with nested flows, and keeps concurrent runs apart', async () => {
    type Context = { log: string[] };
    const inner = flow<number, Context>('inner').pipe((n, { context }) => {
      context.log.push(`inner ${n}`);
      return n;
    });
    const outer = flow<number, Context>('outer')
      .pipe(() => sleep(1))
      .pipe(() => 5)
      .pipe(inner);
    const a: Context = { log: [] };
    const b: Context = { log: [] };
    await Promise.all([outer(1, { context: a }), outer(1, { context: b })]);
    expect([a.log, b.log]).toEqual([['inner 5'], ['inner 5']]);
  });

  // Checked by `npm run typecheck`, not at run time: each `@ts-expect-error` fails the
  // typecheck if the line below it compiles. `check` is never called, only compiled.
  it('checks types of inputs and context', () => {
    const typed = flow<string, { id: number }>().pipe((s) => s.length);
    const check = () => {
      // @ts-expect-error the context is missing
      void typed('a');
      // @ts-expect-error `id` must be a number
      void typed('a', { context: { id: 'x' } });
      // @ts-expect-error the input must be a string
      void typed(1, { context: { id: 1 } });
      // @ts-expect-error the flow outputs a number, but this step takes a string
      typed.pipe((s: string) => s);
      // @ts-expect-error the outer flow has no `id` to give the nested one
      flow<string>().pipe(typed);
      // This one must compile: the outer flow may have more context than the nested one needs.
      flow<string, { id: number; more: string }>().pipe(typed);
    };
    expect(check).toBeTypeOf('function');
  });
});

describe('errors', () => {
  it('records the path through nested flows and keeps the original error', async () => {
    const original = new Error('card declined');
    const charge = flow<number>('charge').pipe('createInvoice', () => {
      throw original;
    });
    const error = await failure(flow<number>('signup').pipe('payment', all({ charge }))(1));
    expect(error.path).toEqual(['signup', 'payment', 'charge', 'createInvoice']);
    expect(error.message).toBe('signup > payment > charge > createInvoice: card declined');
    expect(error.cause).toBe(original);
  });

  it('labels steps by function name, then by position', async () => {
    expect((await failure(flow('f').pipe(boom)())).path).toEqual(['f', 'boom']);
    const f = flow('f')
      .pipe(() => 1)
      .pipe(() => boom());
    expect((await failure(f())).path).toEqual(['f', 'step 2']);
  });

  it('keeps the outer path when a step calls another flow by hand', async () => {
    const inner = flow('inner').pipe(boom);
    const error = await failure(flow('outer').pipe('call', () => inner())());
    expect(error.path).toEqual(['outer', 'call']);
    expect((error.cause as FlowError).path).toEqual(['inner', 'boom']);
  });

  it('wraps thrown values that are not errors', async () => {
    const error = await failure(flow('f').pipe('x', () => Promise.reject('nope'))());
    expect([error.message, error.cause]).toEqual(['f > x: nope', 'nope']);
  });
});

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

describe('settle', () => {
  it('turns failures into values', async () => {
    const f = flow<number[]>('f').pipe(each(settle((n) => (n === 2 ? boom() : n))));
    const [one, two] = await f([1, 2]);
    expect(one).toEqual({ ok: true, value: 1 });
    expect(two).toMatchObject({ ok: false, error: { path: ['f', 'each', '[1]'] } });
  });

  it('does not hide a cancelled run', async () => {
    const controller = new AbortController();
    const after = vi.fn();
    const f = flow()
      .pipe(settle(() => controller.abort(new Error('stop')) ?? boom()))
      .pipe(after);
    expect((await failure(f(undefined, { signal: controller.signal }))).cause).toMatchObject({ message: 'stop' });
    expect(after).not.toHaveBeenCalled();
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

  it('only retries failures that pass `when`', async () => {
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
});

describe('cancelling', () => {
  it('starts no further step, and rejects with the reason as cause', async () => {
    const controller = new AbortController();
    const second = vi.fn();
    const f = flow('f')
      .pipe('first', () => controller.abort('user left'))
      .pipe('second', second);
    const error = await failure(f(undefined, { signal: controller.signal }));
    expect([error.path, error.cause]).toEqual([['f', 'first'], 'user left']);
    expect(second).not.toHaveBeenCalled();
  });

  it('rejects at once when a step ignores the signal', async () => {
    const f = flow('f').pipe('deaf', () => sleep(10_000));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'deaf']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('names the innermost step, also through run() and every built-in', async () => {
    const deaf = flow<unknown>('deaf')
      .pipe('first', () => sleep(1))
      .pipe('second', () => sleep(10_000));
    const f = flow('f').pipe('route', async (_, { run }) => {
      await sleep(1);
      await run(all({ a: retry(settle(timeout(deaf, 9_000)), { attempts: 2 }) }), undefined);
    });
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(30) }));
    expect(error.path).toEqual(['f', 'route', 'all', 'a', 'second']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('does not report an earlier failure that the step already handled', async () => {
    const f = flow('f').pipe('step', async (_, { run }) => {
      await run(boom, undefined).catch(() => {});
      await sleep(10_000);
    });
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect([error.path, (error.cause as Error).name]).toEqual([['f', 'step'], 'TimeoutError']);
  });

  it('reaches steps inside all and each', async () => {
    const signal = AbortSignal.timeout(5);
    const wait = (_: number, scope: { signal: AbortSignal }) =>
      new Promise<void>((_resolve, reject) => {
        scope.signal.addEventListener('abort', () => reject(scope.signal.reason));
      });
    const error = await failure(flow<number[]>().pipe(each(wait))([1, 2], { signal }));
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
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
});

describe('hooks', () => {
  const pathOf = ({ path, kind }: StepInfo) => `${kind} ${path.join(' > ')}`;

  it('are told about every step, the flow itself, nested ones and retries included', async () => {
    const seen: string[] = [];
    const hooks: Hooks = {
      onStart: (step) => seen.push(`start ${pathOf(step)}`),
      onEnd: (step, { ok }) => seen.push(`${ok ? 'ok' : 'failed'} ${pathOf(step)}`),
    };
    let calls = 0;
    const flaky = flow<number>('load').pipe('get', (n) => (++calls === 1 ? boom() : n));
    expect(await flow<number>('f').pipe(retry(flaky, { attempts: 2 }))(7, { hooks })).toBe(7);
    expect(seen).toEqual([
      'start step f',
      'start step f > load', // once: `retry` changes how the step runs, but isn't a step itself
      'start step f > load > get',
      'failed step f > load > get',
      'start step f > load > get',
      'ok step f > load > get',
      'ok step f > load',
      'ok step f',
    ]);
  });

  it('get the output or the error, the time it took, and the same step object at the start and end', async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const signal = expect.any(AbortSignal);
    const f = flow<number>('f')
      .pipe('double', async (n) => n * 2)
      .pipe('fail', boom);
    const error = await failure(f(2, { hooks: { onStart, onEnd } }));
    expect(onEnd.mock.calls).toEqual([
      [
        { name: 'double', path: ['f', 'double'], kind: 'step', input: 2, signal },
        { ok: true, value: 4, ms: expect.any(Number) },
      ],
      [
        { name: 'fail', path: ['f', 'fail'], kind: 'step', input: 4, signal },
        { ok: false, error, ms: expect.any(Number) },
      ],
      [
        { name: 'f', path: ['f'], kind: 'step', input: 2, signal },
        { ok: false, error, ms: expect.any(Number) },
      ],
    ]);
    expect(onEnd.mock.calls[2]?.[0]).toBe(onStart.mock.calls[0]?.[0]);
  });

  it('can be several, for example one for logs and one for metrics', async () => {
    const seen: string[] = [];
    const named = (name: string): Hooks => ({
      onStart: () => seen.push(`${name} start`),
      onEnd: () => seen.push(`${name} end`),
    });
    await flow()(undefined, { hooks: [named('logs'), named('metrics')] });
    expect(seen).toEqual(['logs start', 'metrics start', 'logs end', 'metrics end']);
  });

  it('can choose which steps they are told about', async () => {
    const seen: string[] = [];
    const hooks: Hooks = {
      when: ({ name }) => name === 'b',
      onStart: ({ name }) => seen.push(`start ${name}`),
      onEnd: ({ name }) => seen.push(`end ${name}`),
    };
    await flow('f')
      .also('a', () => {})
      .also('b', () => {})(undefined, { hooks });
    expect(seen).toEqual(['start b', 'end b']);
  });

  it("can't break a step: what they throw is reported on its own", async () => {
    const reported = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {});
    const hooks: Hooks = { onStart: boom, runInside: boom, onEnd: boom };
    expect(await flow('f').pipe('a', () => 1)(undefined, { hooks })).toBe(1);
    expect(reported).toHaveBeenCalledTimes(6);
    expect(() => reported.mock.calls[0]?.[0]()).toThrow('boom');
    reported.mockRestore();
  });
});

it('runs a flow with thousands of steps', async () => {
  let f = flow<number>();
  for (let i = 0; i < 20_000; i++) f = f.pipe((n) => n + 1);
  expect(await f(0)).toBe(20_000);
});

it('hands a query builder to the first step without running the query', async () => {
  const run = vi.fn((resolve: (rows: string[]) => void) => resolve(['ana']));
  const query = { limit: vi.fn(() => query), then: run };
  const f = flow<typeof query>()
    .also(() => {})
    .pipe((given) => {
      expect(run).not.toHaveBeenCalled();
      return given.limit();
    });
  expect(await f(query)).toEqual(['ana']);
  expect(run).toHaveBeenCalledOnce();
});

describe('also', () => {
  it('runs a step and passes its input on', async () => {
    const seen: unknown[] = [];
    const f = flow<number>('f')
      .also('log', async (n) => seen.push(n))
      .also((n) => seen.push(n))
      .pipe((n) => n + 1);
    expect(await f(1)).toBe(2);
    expect(seen).toEqual([1, 1]);
  });

  it('fails and undoes like any other step', async () => {
    const undo = vi.fn();
    const f = flow<number>('f')
      .also('a', () => 'output', { undo: (input, { output }) => undo(input, output) })
      .also('b', boom);
    expect((await failure(f(1))).message).toBe('f > b: boom');
    expect(undo).toHaveBeenCalledWith(1, 'output');
  });
});

describe('undo', () => {
  /** Steps that log what they do, and an undo for each. */
  const setup = () => {
    const log: string[] = [];
    const act = (text: string) => async (n: number) => {
      await sleep(1);
      log.push(text);
      return n;
    };
    const order = flow<number>('order')
      .pipe('reserve', act('reserve'), { undo: act('release') })
      .pipe('charge', act('charge'), { undo: act('refund') });
    return { log, act, order };
  };
  const undone = ['reserve', 'charge', 'refund', 'release'];

  it('does nothing when the flow works', async () => {
    const { log, order } = setup();
    expect(await order(1)).toBe(1);
    expect(log).toEqual(['reserve', 'charge']);
  });

  it('undoes in reverse before rejecting', async () => {
    const { log, order } = setup();
    expect((await failure(order.pipe('ship', boom)(1))).message).toBe('order > ship: boom');
    expect(log).toEqual(undone);
  });

  it('undoes before rejecting when the run is cancelled, wherever the flow sits', async () => {
    const hang = () => sleep(10_000);
    for (const wrap of ['alone', 'all', 'run', 'timeout'] as const) {
      const { log, order } = setup();
      const f = order.pipe('ship', hang);
      const signal = AbortSignal.timeout(30);
      const runs = {
        alone: () => f(1, { signal }),
        all: () => flow<number>().pipe(all({ f, hang }))(1, { signal }),
        run: () => flow<number>().pipe('call', (n, { run }) => Promise.all([run(hang, n), run(f, n)]))(1, { signal }),
        timeout: () => flow<number>().pipe(timeout(f, 30))(1),
      };
      expect((await failure(runs[wrap]())).cause).toMatchObject({ name: 'TimeoutError' });
      expect(log, wrap).toEqual(undone);
    }
  });

  it('undoes a finished inner flow when the outer one fails', async () => {
    for (const inner of ['pipe', 'all', 'run'] as const) {
      const { log, order } = setup();
      const f = flow<number>('outer');
      const steps = {
        pipe: () => f.pipe(order).pipe(boom),
        all: () => f.pipe(all({ order })).pipe(boom),
        run: () => f.pipe('call', (n, { run }) => run(order, n)).pipe(boom),
      };
      await failure(steps[inner]()(1));
      expect(log, inner).toEqual(undone);
    }
  });

  it('waits for a sibling to undo when another one fails', async () => {
    const { log, order } = setup();
    const f = flow<number>().pipe(all({ order: order.pipe(() => sleep(10_000)), fails: () => sleep(20).then(boom) }));
    expect((await failure(f(1))).path.at(-1)).toBe('fails');
    expect(log).toEqual(undone);
  });

  it('uses the undo of a step instead of the ones inside it', async () => {
    const { log, act, order } = setup();
    await failure(
      flow<number>()
        .pipe(order, { undo: act('cancel order') })
        .pipe(boom)(1),
    );
    expect(log).toEqual(['reserve', 'charge', 'cancel order']);
  });

  it('undoes each failed try of a retried flow', async () => {
    const { log, order } = setup();
    let calls = 0;
    const f = order.pipe('ship', (n) => (++calls === 1 ? boom() : n));
    await flow<number>().pipe(retry(f, { attempts: 2 }))(1);
    expect(log).toEqual([...undone, 'reserve', 'charge']);
  });

  it('also undoes a step that failed, because it may have done its work', async () => {
    const undo = vi.fn();
    await failure(
      flow<number>().pipe(
        'charge',
        timeout(() => sleep(10_000), 5),
        { undo },
      )(7),
    );
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({ output: undefined }));
  });

  it('gives the undo the input, the output and the context', async () => {
    const undo = vi.fn();
    const f = flow<number, { db: string }>()
      .pipe((n) => `charge ${n}`, {
        undo: (input, { output, context }) => {
          expectTypeOf(input).toEqualTypeOf<number>();
          expectTypeOf(output).toEqualTypeOf<string | undefined>();
          undo(input, output, context.db);
        },
      })
      .pipe(boom);
    await failure(f(7, { context: { db: 'main' } }));
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, 'charge 7', 'main');
  });

  it('keeps a resource open around the steps that need it, and undoes them before closing it', async () => {
    const { log, order } = setup();
    const openLock = () => {
      return { name: 'lock', [Symbol.asyncDispose]: async () => void log.push('unlock') };
    };
    const f = flow<number>().pipe('with lock', async (n, { run }) => {
      await using lock = openLock();
      log.push(lock.name);
      return await run(order.pipe(boom), n);
    });
    await failure(f(1));
    expect(log).toEqual(['lock', ...undone, 'unlock']);
  });

  it('carries on when an undo fails, and reports both errors', async () => {
    const { log, act } = setup();
    const f = flow<number>('order')
      .pipe('reserve', act('reserve'), { undo: act('release') })
      .pipe('charge', act('charge'), { undo: () => boom() })
      .pipe('ship', () => Promise.reject(new Error('no courier')));
    const error = await failure(f(1));
    expect(log).toEqual(['reserve', 'charge', 'release']);
    expect(error.cause).toMatchObject({ message: 'no courier' });
    expect(error.undoErrors.map(({ path }) => path)).toEqual([['order', 'undo charge']]);
    expect(error.message).toBe('order > ship: no courier; could not undo: order > undo charge: boom');
  });
});

describe('wrap', () => {
  const cached = <Out>(step: Step<string, Out>, cache = new Map<string, Awaited<Out>>()) =>
    wrap(step, async (key, _, call) => {
      if (!cache.has(key)) cache.set(key, await call());
      return cache.get(key)!;
    });

  it('decides whether to run the step, and keeps its name and types', async () => {
    const loadUser = vi.fn(async (id: string) => ({ id }));
    const paths: string[] = [];
    const f = flow<string>('f').pipe('load', cached(loadUser));
    expectTypeOf(f).returns.resolves.toEqualTypeOf<{ id: string }>();

    for (let i = 0; i < 2; i++) await f('ana', { hooks: { onEnd: ({ path }) => paths.push(path.join(' > ')) } });
    expect(loadUser).toHaveBeenCalledTimes(1);
    expect(paths).toEqual(['f > load', 'f', 'f > load', 'f']);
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
      .also('a', () => void log.push('a'), { undo: () => sleep(5).then(() => log.push('undo a')) })
      .pipe('slow', () => sleep(10_000));
    await failure(flow().pipe(wrap(inner, (_, __, call) => call()))(undefined, { signal: AbortSignal.timeout(5) }));
    expect(log).toEqual(['a', 'undo a']);
  });
});

describe('engine', () => {
  it('runs every step, nested ones and undos included', async () => {
    const seen: string[] = [];
    const engine: Engine = {
      run: ({ kind, path }, execute) => {
        seen.push(`${kind} ${path.join(' > ')}`);
        return execute();
      },
    };
    const f = flow('f')
      .also('a', () => 1, { undo: () => {} })
      .pipe('both', all({ b: () => 2, c: boom }));
    await failure(f(undefined, { engine }));
    expect(seen).toEqual([
      'step f',
      'step f > a',
      'step f > both',
      'step f > both > b',
      'step f > both > c',
      'undo f > undo a',
    ]);
  });

  it('can answer instead of a step, which the hooks are not told about', async () => {
    const seen: string[] = [];
    const engine: Engine = { run: async ({ name }, execute) => (name === 'boom' ? 'saved' : execute()) };
    const f = flow('f').pipe(boom);
    expect(await f(undefined, { engine, hooks: { onStart: ({ name }) => seen.push(name) } })).toBe('saved');
    expect(seen).toEqual(['f']);
  });

  it('fails the step when it throws, like the step would', async () => {
    const engine: Engine = {
      run: ({ name }, execute) => (name === 'a' ? Promise.reject(new Error('no engine')) : execute()),
    };
    const error = await failure(flow('f').pipe('a', () => 1)(undefined, { engine }));
    expect(error.message).toBe('f > a: no engine');
  });
});
