import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { asResult, createFlow, flow, withUndo } from '../src/index.ts';
import type { Flow, FlowScope, Plugin, PluginStep, Scope } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';
import { breaker, breakers, cache, limits, locks } from './standalone-plugins.ts';

const twoAttempts = { attempts: 2, delay: 0 };

/** A plugin that writes down when it starts and ends around a step. */
const loggingPlugin = (log: string[], priority = 0): Plugin<string> => ({
  priority,
  async run(value, step) {
    log.push(`${value} starts`);
    try {
      return await step.execute();
    } finally {
      log.push(`${value} ends`);
    }
  },
});

describe('plugins from other packages', () => {
  type Withdrawal = { account: string; amount: number };
  const setup = () => {
    const balances = new Map([
      ['john', 100],
      ['jane', 100],
    ]);
    const change = async (account: string, amount: number) => {
      const balance = balances.get(account)!;
      await sleep(5); // without a lock, two changes read the same balance here
      balances.set(account, balance + amount);
    };
    const withdraw = withUndo(
      ({ account, amount }: Withdrawal) => change(account, -amount),
      ({ account, amount }) => change(account, amount),
    );
    return { balances, withdraw };
  };

  it('a lock: one step at a time for each account, also for its undo', async () => {
    const { balances, withdraw } = setup();
    const pay = createFlow({ plugins: { lock: locks() } })('pay', async (withdrawal: Withdrawal, { run }) => {
      await run(withdraw, withdrawal, { lock: ({ account }) => account });
      if (withdrawal.amount === 20) boom();
    });
    await Promise.allSettled([20, 20, 5, 5].map((amount) => pay({ account: 'john', amount })));
    expect(balances.get('john')).toBe(90);
  });

  it('a lock is held until the function has really ended, but the caller hears of a timeout at once', async () => {
    const log: string[] = [];
    const ignoresSignal = async (name: string) => {
      log.push(`${name} starts`);
      await sleep(80);
      log.push(`${name} ends`);
    };
    const f = createFlow({ plugins: { lock: locks() } })('f', (name: string, { run }) =>
      run(ignoresSignal, name, { lock: 'one', timeout: name === 'first' ? 60 : 1000 }),
    );
    const first = failure(f('first')).then(() => log.push('first gave up'));
    await Promise.all([first, f('second')]);
    expect(log).toEqual(['first starts', 'first gave up', 'first ends', 'second starts', 'second ends']);
  });

  it('a lock is not held forever by a function that never ends, so its undo can run', async () => {
    const undo = vi.fn();
    const f = createFlow({ plugins: { lock: locks() } })('f', (timeout: number | false, { run }) =>
      run(
        withUndo(() => new Promise<never>(() => {}), undo),
        undefined,
        { lock: 'one', timeout },
      ),
    );
    await failure(f(10));
    expect(undo).toHaveBeenCalledOnce();

    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const cancelled = failure(f(false, { signal: stop.signal }));
      await vi.advanceTimersByTimeAsync(0);
      stop.abort('left');
      await vi.advanceTimersByTimeAsync(5000);
      await cancelled;
      expect(undo).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a lock leaves no timer behind, which would keep Node.js running', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const f = createFlow({ plugins: { lock: locks() } })('f', (_, { run }) =>
        run(() => sleep(5), undefined, { lock: 'john' }),
      );
      const ended = failure(f(undefined, { signal: controller.signal }));
      await vi.advanceTimersByTimeAsync(1);
      controller.abort('user left');
      await vi.advanceTimersByTimeAsync(10);
      await ended;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a lock around a flow waits for every step in it', async () => {
    const log: string[] = [];
    const ignoresSignal = () => sleep(80).then(() => log.push('ended'));
    const plugins = { lock: locks() };
    const outer = createFlow({ plugins });
    const inner = flow('inner', (_, { run }) => run(ignoresSignal));
    const f = outer('f', async (_, { run }) => {
      await run(asResult(inner), undefined, { lock: 'one', timeout: 60 });
      await run(() => log.push('next'), undefined, { lock: 'one' });
    });
    await f();
    expect(log).toEqual(['ended', 'next']);
  });

  it('a cache: the step runs once, and its undo is never answered from it', async () => {
    const charge = vi.fn(async (id: string) => ({ id }));
    const refund = vi.fn();
    const f = createFlow({ plugins: { cache: cache() } })('f', async (id: string, { run }) => {
      const first = await run(charge, id, { cache: (key) => key });
      const second = await run(withUndo(charge, refund), id, { cache: (key) => key });
      expectTypeOf(second).toEqualTypeOf<{ id: string }>();
      expect(second).toBe(first);
      boom();
    });
    await failure(f('42'));
    expect(charge).toHaveBeenCalledOnce();
    expect(refund).toHaveBeenCalledOnce();
  });

  it('a limit takes a turn for each try, and waiting for it takes no time from the step', async () => {
    const limit = { take: vi.fn(() => sleep(30)) };
    const step = vi.fn(boom);
    const f = createFlow({ plugins: { limit: limits }, timeout: 20, retry: twoAttempts })('f', (_, { run }) =>
      run(step, undefined, { limit }),
    );
    expect((await failure(f())).cause).toMatchObject({ message: 'boom' });
    expect([limit.take.mock.calls.length, step.mock.calls.length]).toEqual([2, 2]);
  });

  it('a circuit breaker counts a timeout as a failure', async () => {
    const hang = vi.fn(() => sleep(10_000));
    const state = breaker(1);
    const f = createFlow({ plugins: { breaker: breakers }, timeout: 5, retry: twoAttempts })('f', (_, { run }) =>
      run(hang, undefined, { breaker: state }),
    );
    expect((await failure(f())).message).toBe(`f > ${hang.name}: the service is down`);
    expect(hang).toHaveBeenCalledOnce();
  });
});

describe('a plugin', () => {
  it('goes around all tries with `run`, and around each one with `attempt`', async () => {
    const log: string[] = [];
    const both: Plugin<string> = {
      async run(value, { execute, name, path, kind, input, options }) {
        log.push(`run ${value}`);
        expect({ name, path, kind, input, options }).toEqual({
          name: 'step',
          path: ['f', 'step'],
          kind: 'step',
          input: 7,
          options: { timeout: undefined, retry: twoAttempts },
        });
        return execute();
      },
      attempt: (value, step) => (log.push(`attempt ${value}`), step.execute()),
    };
    const f = createFlow({ plugins: { both } })('f', (n: number, { run }) =>
      run(() => boom(), n, { both: (input) => `for ${input}`, retry: twoAttempts }),
    );
    await failure(f(7));
    expect(log).toEqual(['run for 7', 'attempt for 7', 'attempt for 7']);
  });

  it('is only called for a step with its option', async () => {
    const log: string[] = [];
    const f = createFlow({ plugins: { note: loggingPlugin(log) } })('f', async (_, { run }) => {
      await run(() => {});
      await run(() => {}, undefined, { note: undefined });
      await run(() => {}, undefined, { note: 'a' });
    });
    await f();
    expect(log).toEqual(['a starts', 'a ends']);
  });

  it('with the highest priority goes around the others, however the object is written', async () => {
    const log: string[] = [];
    const [high, low] = [loggingPlugin(log, 2), loggingPlugin(log, 1)];
    for (const plugins of [
      { high, low },
      { low, high },
    ]) {
      const f = createFlow({ plugins })('f', (_, { run }) => run(() => {}, undefined, { low: 'low', high: 'high' }));
      await f();
      expect(log.splice(0)).toEqual(['high starts', 'low starts', 'low ends', 'high ends']);
    }
  });

  it('can not have the same priority as another one that it meets', () => {
    const message =
      'the plugins "a" and "b" have the same priority. Give the one that goes around the other a higher one';
    expect(() => createFlow({ plugins: { a: loggingPlugin([]), b: loggingPlugin([]) } })).toThrow(
      new TypeError(message),
    );
    expect(() => createFlow({ plugins: { a: limits, b: limits } })).toThrow(TypeError);
    expect(() => createFlow({ plugins: { lock: locks(), breaker: breakers } })).not.toThrow(); // they never meet
  });

  it('goes around the hooks of a step, so they are not told about one that did not run here', async () => {
    const elsewhere: Plugin<string> = { run: async (value, step) => step.resolveWith(value) };
    const onStart = vi.fn();
    const step = vi.fn(() => 'here');
    const f = createFlow({ plugins: { elsewhere } })('f', (_, { run }) =>
      run(step, undefined, { elsewhere: 'elsewhere' }),
    );
    expect(await f(undefined, { hooks: { onStart } })).toBe('elsewhere');
    expect(onStart).toHaveBeenCalledOnce(); // for the flow
    expect(step).not.toHaveBeenCalled();
  });

  it('counts for a flow as a whole, given with `run` or when it was made', async () => {
    const log: string[] = [];
    const appFlow = createFlow({ plugins: { note: loggingPlugin(log) } });
    const inner = appFlow('inner', (n: number, { run }) => run(() => log.push('inside'), n), { note: (n) => `${n}` });
    await inner(1);
    await appFlow('outer', (_, { run }) => run(inner, 2, { note: 'other' }))();
    expect(log).toEqual(['1 starts', 'inside', '1 ends', 'other starts', 'inside', 'other ends']);
  });

  it('that fails after the step ran has its work undone, and the path says where', async () => {
    const undo = vi.fn();
    const failsAfterStep: Plugin<true> = { run: (_, step) => step.execute().then(boom) };
    const inner = flow('inner', (_, { run }) => run(withUndo(() => {}, undo)));
    const f = createFlow({ plugins: { failsAfterStep } })('f', async (_, { run }) => {
      const { ok } = await run(asResult(inner), undefined, { failsAfterStep: true });
      return [ok, undo.mock.calls.length];
    });
    expect(await f()).toEqual([false, 1]);
    const g = createFlow({ plugins: { failsAfterStep } })('g', (_, { run }) =>
      run(() => {}, undefined, { failsAfterStep: true }),
    );
    expect((await failure(g())).message).toBe('g > step: boom');
  });

  it('that stops waiting for the step cancels it', async () => {
    const aborted = vi.fn();
    const hang = (_: void, { signal }: Scope) => new Promise(() => signal.addEventListener('abort', aborted));
    const impatient: Plugin<true> = {
      run: (_, step) => Promise.race([step.execute(), sleep(5).then(() => step.resolveWith('no answer'))]),
    };
    const f = createFlow({ plugins: { impatient } })('f', (_, { run }) => run(hang, undefined, { impatient: true }));
    expect(await f()).toBe('no answer');
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('can stop the step with a signal, which ends its tries', async () => {
    const lockLost = new AbortController();
    const step = vi.fn(() => lockLost.abort(new Error('lost the lock')) ?? sleep(10_000));
    const lease: Plugin<true> = { run: (_, { execute }) => execute(lockLost.signal) };
    const f = createFlow({ plugins: { lease } })('f', (_, { run }) =>
      run(step, undefined, { lease: true, retry: twoAttempts }),
    );
    expect((await failure(f())).cause).toMatchObject({ message: 'lost the lock' });
    expect(step).toHaveBeenCalledOnce();
  });

  it('learns that the step has ended after its last try, not between two', async () => {
    const log: string[] = [];
    const logsEnd: Plugin<true> = {
      run: (_, step) => {
        const output = step.execute();
        void step.waitUntilEnded().then(() => log.push('ended'));
        return output;
      },
    };
    const f = createFlow({ plugins: { logsEnd } })('f', async (_, { run }) => {
      await run(
        asResult(() => (log.push('try'), boom())),
        undefined,
        {
          logsEnd: true,
          retry: { attempts: 2, delay: 5 },
        },
      );
      await sleep(5);
    });
    await f();
    expect(log).toEqual(['try', 'try', 'ended']);
  });

  it('is not called again after the run was cancelled', async () => {
    const stop = new AbortController();
    const take = vi.fn(async () => {});
    const f = createFlow({ plugins: { limit: limits } })('f', (_, { run }) =>
      run(boom, undefined, { limit: { take }, retry: () => (stop.abort('left'), 60_000) }),
    );
    expect((await failure(f(undefined, { signal: stop.signal }))).cause).toBe('left');
    expect(take).toHaveBeenCalledOnce();
  });

  it('that hangs does not hold up a cancelled run', async () => {
    const stuck: Plugin<true> = { run: () => new Promise(() => {}) };
    const f = createFlow({ plugins: { stuck } })('f', (_, { run }) => run(boom, undefined, { stuck: true }));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect([error.path, error.cause]).toEqual([['f', 'boom'], expect.objectContaining({ name: 'TimeoutError' })]);
  });

  it('is called for the undo of a flow with the options that the flow was made with', async () => {
    const log: string[] = [];
    const appFlow = createFlow({ plugins: { note: loggingPlugin(log) } });
    const inner = appFlow('inner', () => {}, { note: 'inner' });
    const f = appFlow('f', async (_, { run }) => {
      await run(withUndo(asResult(inner), () => log.push('undo')));
      boom();
    });
    await failure(f());
    expect(log).toEqual(['inner starts', 'inner ends', 'inner starts', 'undo', 'inner ends']);
  });

  it('is called for an undo with the option of its step, and with the timeout and retry of the undo', async () => {
    const seen: unknown[] = [];
    const watch: Plugin<string> = {
      run: (value, step) => (seen.push([value, step.kind, step.options]), step.execute()),
    };
    const f = createFlow({ plugins: { watch } })('f', (n: number, { run }) =>
      run(
        withUndo(boom, () => {}, { timeout: 50 }),
        n,
        { watch: (input) => `${input}`, retry: twoAttempts },
      ),
    );
    await failure(f(7));
    expect(seen).toEqual([
      ['7', 'step', { timeout: undefined, retry: twoAttempts }],
      ['7', 'undo', { timeout: 50, retry: undefined }],
    ]);
  });
});

describe('a nested flow', () => {
  const plugins = { lock: locks(), cache: cache() };
  const inside = (inner: Flow<void, string>) => createFlow({ plugins })('outer', (_, { run }) => run(inner))();

  it('fits if it has the same plugins, or none', async () => {
    const same = { cache: plugins.cache, lock: plugins.lock };
    for (const make of [createFlow({ plugins: same }), createFlow({ timeout: 5 }), flow]) {
      expect(await inside(make('inner', () => 'fits'))).toBe('fits');
    }
  });

  it('fails if it has others, because a step could lose its lock', async () => {
    const { lock } = plugins;
    const others = [
      createFlow({ plugins: { lock } }),
      createFlow({ plugins: { lock, cache: cache() } }),
      createFlow({ plugins: { lock, memory: plugins.cache } }),
    ];
    for (const make of others) {
      const error = await failure(inside(make('inner', () => 'fits')));
      expect(error.message).toBe('outer > inner: this flow was made with other plugins than the flow around it');
    }
    const outer = flow('outer', (_, { run }) => run(createFlow({ plugins })('inner', () => 1)));
    expect((await failure(outer())).path).toEqual(['outer', 'inner']);
  });
});

// Checked by `pnpm typecheck`, not at run time.
it('checks the types of the options', () => {
  const plugins = { lock: locks(), limit: limits };
  const appFlow = createFlow({ plugins });
  const check = () => {
    appFlow('f', async (order: { id: string }, { run }) => {
      const step = ({ id }: { id: string }) => id;
      await run(step, order, { lock: 'one', timeout: 5 });
      await run(step, order, { lock: (input) => (expectTypeOf(input).toEqualTypeOf<{ id: string }>(), input.id) });
      // @ts-expect-error a lock has a name
      await run(step, order, { lock: 5 });
      // @ts-expect-error the input has no `account`
      await run(step, order, { lock: ({ account }) => account });
      // @ts-expect-error there is no such plugin
      await run(step, order, { cache: 'one' });
    });
    // A value that is a function comes from a function, because that one gets the input.
    const pool = async (work: () => Promise<unknown>) => void (await work());
    const pooled: Plugin<typeof pool> = { run: (_, step) => step.execute() };
    createFlow({ plugins: { pooled } })('f', async (n: number, { run }) => {
      await run((m: number) => m, n, { pooled: () => pool });
      // @ts-expect-error it would be called with the input
      await run((m: number) => m, n, { pooled: pool });
    });
    // With a context, the scope names the plugins too.
    appFlow('f', (_: void, { run }: FlowScope<{ db: string }, typeof plugins>) =>
      run(boom, undefined, { lock: 'one' }),
    );
    // It can name fewer plugins than its flow has, but no others.
    const withLock = (_: void, { run }: FlowScope<unknown, { lock: typeof plugins.lock }>) =>
      run(boom, undefined, { lock: 'one' });
    appFlow('f', withLock);
    appFlow('f', (_: void, { run }: FlowScope<{ db: string }>) => run(boom));
    // @ts-expect-error the plain `flow` has no plugins, so this one would run without its lock
    flow('f', withLock);
    // @ts-expect-error neither has this one
    createFlow()('f', withLock);
    // @ts-expect-error it has another plugin
    createFlow({ plugins: { limit: limits } })('f', withLock);
    // @ts-expect-error without a plugin there is no such option
    flow('f', (_, { run }) => run(boom, undefined, { lock: 'one' }));
    // @ts-expect-error every step already has this option
    createFlow({ plugins: { timeout: locks() } });
    // @ts-expect-error an output from elsewhere needs `resolveWith`
    const wrong: Plugin<string> = { run: async () => 'saved' };
    const used: Plugin<string> = { run: (_, step: PluginStep<never>) => step.execute() };
    return [wrong, used];
  };
  expect(check).toBeTypeOf('function');
});
