import { getEventListeners } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { flow, withUndo } from '../src/index.ts';
import type { Flow, FlowScope, Hook, Scope, Step } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

const ignoresSignal = () => sleep(10_000);

describe('cancelling', () => {
  it('starts no further step, and rejects with the reason as cause', async () => {
    const controller = new AbortController();
    const cancel = () => controller.abort('user left');
    const second = vi.fn();
    const f = flow('f', async (_, { run }) => {
      await run(cancel);
      await run(second);
    });
    const error = await failure(f(undefined, { signal: controller.signal }));
    expect([error.path, error.cause]).toEqual([['f', 'cancel'], 'user left']);
    expect(second).not.toHaveBeenCalled();
  });

  it('calls nothing if the run was cancelled before it started', async () => {
    const fn = vi.fn();
    const error = await failure(flow('f', fn)(undefined, { signal: AbortSignal.abort('too late') }));
    expect(error.message).toBe('f: too late');
    expect(fn).not.toHaveBeenCalled();
  });

  it('rejects at once when a step ignores the signal', async () => {
    const f = flow('f', (_, { run }) => run(ignoresSignal));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'ignoresSignal']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('names the innermost step', async () => {
    const inner = flow('inner', async (_, { run }) => {
      await run(() => sleep(1));
      await run(ignoresSignal);
    });
    const f = flow('f', (_, { run }) => run(inner));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(30) }));
    expect(error.path).toEqual(['f', 'inner', 'ignoresSignal']);
  });

  it('does not report an earlier failure that the flow already handled', async () => {
    const f = flow('f', async (_, { run }) => {
      await run(boom).catch(() => {});
      await ignoresSignal();
    });
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect([error.path, (error.cause as Error).name]).toEqual([['f'], 'TimeoutError']);
  });

  it('cancels a flow that catches the error of a cancelled step and carries on', async () => {
    const f = flow('f', (_, { run }) => run(ignoresSignal).catch(() => 'done'));
    expect((await failure(f(undefined, { signal: AbortSignal.timeout(5) }))).path).toEqual(['f', 'ignoresSignal']);
  });

  it('has the reason as cause, not what the flow throws because of it', async () => {
    const f = flow('f', async (_, { run }) => {
      await run(() => sleep(10_000)).catch(() => {});
      throw new Error('gave up');
    });
    const { cause } = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect(cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('tells a step with a timeout at once, and not when its time is over', async () => {
    const controller = new AbortController();
    const heard = vi.fn();
    const waiting = (_: void, { signal }: Scope) =>
      new Promise<never>(() => {
        signal.addEventListener('abort', () => heard(signal.reason));
        controller.abort('user left');
      });
    const f = flow('f', (_, { run }) => run(waiting, undefined, { timeout: 200 }));
    await failure(f(undefined, { signal: controller.signal }));
    expect(heard).toHaveBeenCalledExactlyOnceWith('user left');
  });

  it('cancels thenables, such as Knex and Drizzle queries, like promises', async () => {
    const query = () => ({ then: () => {} });
    const f = flow('f', (_, { run }) => run(query));
    expect((await failure(f(undefined, { signal: AbortSignal.timeout(5) }))).path).toEqual(['f', 'query']);
  });

  it('leaves no listener on the signal of the caller', async () => {
    const { signal } = new AbortController();
    const add = vi.spyOn(signal, 'addEventListener');
    const remove = vi.spyOn(signal, 'removeEventListener');
    const f = flow('f', (_, { run }) => run(() => sleep(1), undefined, { timeout: 100 }));
    await f(undefined, { signal });
    expect(add).toHaveBeenCalled();
    const calls = ({ mock }: typeof add | typeof remove) => mock.calls.map(([type, listener]) => [type, listener]);
    expect(calls(remove)).toEqual(expect.arrayContaining(calls(add)));
  });

  it('leaves no listener on it either when the flow has a timeout', async () => {
    const { signal } = new AbortController();
    const listening = new Set<unknown>();
    vi.spyOn(signal, 'addEventListener').mockImplementation((_, listener) => void listening.add(listener));
    vi.spyOn(signal, 'removeEventListener').mockImplementation((type, listener) => {
      if (type === 'abort') listening.delete(listener);
    });
    const during = await flow('f', () => listening.size, { timeout: 100 })(undefined, { signal });
    expect([during > 0, listening.size]).toEqual([true, 0]);
  });

  it('fails the run with the reason, whatever the flow does while a step is still being undone', async () => {
    const slowUndo = withUndo(
      () => sleep(1),
      () => sleep(5),
    );
    for (const end of [() => 'done', boom]) {
      const controller = new AbortController();
      const f = flow('f', (_, { run }) => {
        run(slowUndo).catch(() => {});
        controller.abort('user left');
        return end();
      });
      expect((await failure(f(undefined, { signal: controller.signal }))).cause).toBe('user left');
    }
  });

  it('names the step it hit, however short before it another one has ended', async () => {
    const quick = async () => {};
    for (let ticks = 0; ticks < 20; ticks++) {
      const controller = new AbortController();
      const f = flow('f', async (_, { run }) => {
        const both = Promise.all([run(quick), run(ignoresSignal)]);
        for (let i = 0; i < ticks; i++) await null;
        controller.abort('user left');
        await both;
      });
      expect((await failure(f(undefined, { signal: controller.signal }))).path).toHaveLength(2);
    }
  });

  it('does not tell a step that has already ended', async () => {
    const aborted = vi.fn();
    const quick = (_: void, { signal }: Scope) => signal.addEventListener('abort', aborted);
    const f = flow('f', async (_, { run }) => {
      await run(quick);
      await run(() => sleep(1));
    });
    await f();
    expect(aborted).not.toHaveBeenCalled();
  });
});

describe('a flow that calls itself', () => {
  /** Starts a flow inside itself until there are `levels` of them, and then runs `last`. */
  const visitThen = (last: Step<void, unknown>, { levels = 1000, signal = new AbortController().signal } = {}) => {
    const visit: Flow<number, unknown> = flow('visit', (level: number, { run }) =>
      level < levels ? run(visit, level + 1) : run(last),
    );
    return visit(1, { signal });
  };
  const hang = () => new Promise(() => {});

  it('works a thousand times, and fails like any other', async () => {
    expect(await visitThen(() => 'done')).toBe('done');
    expect((await failure(visitThen(boom))).message).toMatch(/visit > boom: boom$/);
  });

  it('fails when it does so without end, and undoes what it did', async () => {
    const open = new Set<number>();
    const openPage = withUndo(
      (page: number) => open.add(page),
      (page) => open.delete(page),
    );
    const visitPage: Flow<number, unknown> = flow('visitPage', async (page: number, { run }) => {
      await run(openPage, page);
      if (page === 500) expect(open.size).toBe(500);
      return run(visitNext, page + 1);
    });
    const visitNext = flow('visitNext', (page: number, { run }) => run(visitPage, page));
    const error = await failure(visitPage(1));
    expect(error.cause).toEqual(
      new RangeError('more than 1000 steps are inside each other. Does "visitPage" call itself without end?'),
    );
    expect([open.size, error.undoErrors]).toEqual([0, []]);
  });

  it('can still undo the deepest step with a flow', async () => {
    const undone = vi.fn();
    const undo = flow('undo', (_: void, { run }) => run(undone));
    await failure(visitThen(withUndo(boom, undo)));
    expect(undone).toHaveBeenCalledOnce();
  });

  it('is cancelled at once, down to its last step, and however deep that is, the stack stays short', async () => {
    const stackTraceLimit = Error.stackTraceLimit;
    Error.stackTraceLimit = Infinity;
    /** How many functions are running inside each other when the last step hears of the cancel. */
    const callsAtCancel = async (levels: number) => {
      const stop = new AbortController();
      const lastSignal = Promise.withResolvers<AbortSignal>();
      const last = (_: void, { signal }: Scope) => (lastSignal.resolve(signal), hang());
      const failed = failure(visitThen(last, { levels, signal: stop.signal }));
      const signal = await lastSignal.promise;
      let calls: number | undefined;
      signal.addEventListener('abort', () => (calls = new Error().stack?.split('\n').length));
      stop.abort('left');
      expect(signal.reason).toBe('left'); // without waiting
      expect((await failed).cause).toBe('left');
      return calls;
    };
    try {
      expect(await callsAtCancel(1000)).toBe(await callsAtCancel(10));
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
    }
  });
});

describe('steps end with the flow that started them', () => {
  it('cancels the ones that nobody waits for any more', async () => {
    const aborted = vi.fn();
    const slow = (_: void, { signal }: Scope) => new Promise<never>(() => signal.addEventListener('abort', aborted));
    await flow('f', (_, { run }) => Promise.race([sleep(5), run(slow)]))();
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('tells them why', async () => {
    let reason: unknown;
    const waiting = (_: void, { signal }: Scope) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve((reason = signal.reason))));
    await flow('f', (_, { run }) => void run(waiting))();
    expect(reason).toMatchObject({ name: 'AbortError', message: 'what started it has ended' });
  });

  it('starts nothing new afterwards, and hooks are not told about it', async () => {
    const late = vi.fn();
    const onStart = vi.fn();
    const hooks: Hook = { onStart };
    for (const fails of [false, true]) {
      let ended: Promise<unknown> | undefined;
      const f = flow('f', (_, { run }: FlowScope) => {
        ended = sleep(5).then(() => run(late));
        if (fails) boom();
      });
      await f(undefined, { hooks }).catch(() => {});
      await expect(ended).rejects.toThrow(fails ? 'boom' : 'what started it has ended');
    }
    expect(late).not.toHaveBeenCalled();
    expect(onStart).toHaveBeenCalledTimes(2);
  });

  it('fails the ones that the flow calls too late, also if it does not wait for them', async () => {
    const late: Promise<unknown>[] = [];
    const f = flow('f', async (_, { run }) => {
      await sleep(10);
      late.push(run(boom), run(boom)); // nobody looks at these, and Vitest fails if one is reported as unhandled
      await late[0];
    });
    await failure(f(undefined, { signal: AbortSignal.timeout(2) }));
    await sleep(20);
    expect(await Promise.allSettled(late)).toMatchObject(Array(2).fill({ reason: { name: 'TimeoutError' } }));
  });

  it('leaves no listener behind on the signals of a run, which may live long', async () => {
    const open = new Map<unknown, number>();
    const count = (change: number) =>
      function (this: AbortSignal, ...[type, listener]: Parameters<AbortSignal['addEventListener']>) {
        if (type === 'abort') open.set(listener, (open.get(listener) ?? 0) + change);
      };
    const added = vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(count(1));
    const removed = vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(count(-1));
    try {
      const inner = flow('inner', (_, { run }) => run(() => 'done', undefined, { timeout: 1000 }));
      await flow('f', (_, { run }) => run(inner))(undefined, { signal: new AbortController().signal });
    } finally {
      added.mockRestore();
      removed.mockRestore();
    }
    expect(open.size).toBeGreaterThan(2);
    expect([...open.values()].filter((left) => left !== 0)).toEqual([]);
  });

  it('leaves no listener behind for each try of a step, while the step is still being tried', async () => {
    const listening: number[] = [];
    const load = (_: void, { signal }: Scope) => {
      listening.push(getEventListeners(signal, 'abort').length);
      if (listening.length < 10) boom();
    };
    const save = withUndo(load, () => {});
    await flow('f', (_, { run }) => run(save, undefined, { retry: { attempts: 10, delay: 0 } }))();
    expect(listening).toEqual(Array(10).fill(listening[0]));
  });

  it('leaves no listener behind for one that never ends', async () => {
    let stepSignal: AbortSignal | undefined;
    const hang = (_: void, { signal }: Scope) => new Promise(() => (stepSignal = signal));
    await failure(flow('f', (_, { run }) => run(hang, undefined, { timeout: 5 }))());
    expect(getEventListeners(stepSignal!, 'abort')).toEqual([]);
  });

  it('does not wait for one that never ends when another fails', async () => {
    const f = flow('f', (_, { run }) => Promise.all([run(boom), run(() => new Promise<never>(() => {}))]));
    expect((await failure(f())).path).toEqual(['f', 'boom']);
  });
});
