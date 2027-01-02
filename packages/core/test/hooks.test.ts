import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, vi } from 'vitest';
import { asResult, createRunner, flow, named, withUndo } from '../src/index.ts';
import type { Flow, Hook, Journal, Scope, Step, StepInfo } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

describe('hooks', () => {
  const pathOf = ({ path, kind }: StepInfo) => `${kind} ${path.join(' > ')}`;

  it('are told about every step, the flow itself, nested ones and retries included', async () => {
    const seen: string[] = [];
    const hooks: Hook = {
      onStart: (step) => seen.push(`start ${pathOf(step)}`),
      onEnd: (step, { ok }) => seen.push(`${ok ? 'ok' : 'failed'} ${pathOf(step)}`),
    };
    let calls = 0;
    const get = (n: number) => (++calls === 1 ? boom() : n);
    const load = flow('load', (n: number, { run }) => run(get, n));
    const f = flow('f', (n: number, { run }) => run(load, n, { retry: { attempts: 2, delay: 0 } }));
    expect(await f(7, { hooks })).toBe(7);
    expect(seen).toEqual([
      'start step f',
      'start step f > load', // once, because its tries are not steps of their own
      'start step f > load > get',
      'failed step f > load > get',
      'start step f > load > get',
      'ok step f > load > get',
      'ok step f > load',
      'ok step f',
    ]);
  });

  it('tell the outermost flow from a flow that is a step of it', async () => {
    const seen: [path: string, isOutermostFlow: boolean][] = [];
    const hooks: Hook = { onStart: ({ path, isOutermostFlow }) => seen.push([path.join(' > '), isOutermostFlow]) };
    const inner = flow('inner', (_, { run }) => run(function work() {}));
    await inner(undefined, { hooks });
    expect(seen.splice(0)).toEqual([
      ['inner', true],
      ['inner > work', false],
    ]);

    const asStep = [
      ['outer', true],
      ['outer > inner', false],
      ['outer > inner > work', false],
    ];
    const steps: Step<void, unknown>[] = [inner, asResult(inner), named('inner', inner), withUndo(inner, () => {})];
    for (const step of steps) {
      await flow('outer', (_, { run }) => run(step))(undefined, { hooks });
      expect(seen.splice(0)).toEqual(asStep);
    }
  });

  it('tell whether a flow that a step calls by hand is a part of its run', async () => {
    const seen: [path: string, isOutermostFlow: boolean, id: string][] = [];
    const hooks: Hook = {
      onStart: ({ path, isOutermostFlow, id }) => seen.push([path.join(' > '), isOutermostFlow, id]),
    };
    const inner = flow('inner', () => {});
    const outer = flow('outer', async (_, { run }) => {
      await run(function withScope(_: void, scope: Scope) {
        return inner(undefined, scope);
      });
      await run(function withoutScope() {
        return inner(undefined, { hooks, id: 'b' });
      });
    });
    await outer(undefined, { hooks, id: 'a' });
    expect(seen).toEqual([
      ['outer', true, 'a'],
      ['outer > withScope', false, 'a'],
      ['outer > withScope > inner', false, 'a'],
      ['outer > withoutScope', false, 'a'],
      ['inner', true, 'b'], // a run of its own
    ]);
  });

  it('get the output or the error, the time it took, and the same step object at the start and end', async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const signal = expect.any(AbortSignal);
    const double = async (n: number) => n * 2;
    const f = flow('f', async (n: number, { run }) => run(boom, await run(double, n)));
    const error = await failure(f(2, { hooks: { onStart, onEnd } }));
    expect(onEnd.mock.calls).toEqual([
      [
        {
          name: 'double',
          path: ['f', 'double'],
          kind: 'step',
          isOutermostFlow: false,
          id: expect.any(String),
          idempotencyKey: expect.any(String),
          input: 2,
          signal,
        },
        { ok: true, value: 4, ms: expect.any(Number) },
      ],
      [
        {
          name: 'boom',
          path: ['f', 'boom'],
          kind: 'step',
          isOutermostFlow: false,
          id: expect.any(String),
          idempotencyKey: expect.any(String),
          input: 4,
          signal,
        },
        { ok: false, error, handled: false, ms: expect.any(Number) },
      ],
      [
        {
          name: 'f',
          path: ['f'],
          kind: 'step',
          isOutermostFlow: true,
          id: expect.any(String),
          idempotencyKey: expect.any(String),
          input: 2,
          signal,
        },
        { ok: false, error, handled: false, ms: expect.any(Number) },
      ],
    ]);
    expect(onEnd.mock.calls[2]?.[0]).toBe(onStart.mock.calls[0]?.[0]);
  });

  it('are told whether a failure was handled, but a cancelled step is not', async () => {
    const seen: unknown[] = [];
    const hooks: Hook = { onEnd: ({ name }, result) => seen.push([name, result.ok || result.handled]) };
    await flow('f', (_, { run }) => run(asResult(boom)))(undefined, { hooks });
    expect(seen).toEqual([
      ['boom', true],
      ['f', true],
    ]);

    seen.length = 0;
    const hang = () => sleep(10_000);
    const f = flow('f', (_, { run }) => run(asResult(hang)));
    await failure(f(undefined, { hooks, signal: AbortSignal.timeout(5) }));
    expect(seen).toEqual([
      ['hang', false],
      ['f', false],
    ]);
  });

  it('can be several, for example one for logs and one for metrics', async () => {
    const seen: string[] = [];
    const named = (name: string): Hook => ({
      onStart: () => seen.push(`${name} start`),
      onEnd: () => seen.push(`${name} end`),
    });
    await flow('f', () => {})(undefined, { hooks: [named('logs'), named('metrics')] });
    expect(seen).toEqual(['logs start', 'metrics start', 'logs end', 'metrics end']);
  });

  it('can choose which steps they are told about', async () => {
    const seen: string[] = [];
    const hooks: Hook = {
      when: ({ name }) => name === 'b',
      onStart: ({ name }) => seen.push(`start ${name}`),
      onEnd: ({ name }) => seen.push(`end ${name}`),
    };
    const a = () => {};
    const b = () => {};
    await flow('f', (_, { run }) => Promise.all([run(a), run(b)]))(undefined, { hooks });
    expect(seen).toEqual(['start b', 'end b']);
  });

  it("can't break a step: what they throw is logged", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hooks: Hook = { onStart: boom, runInside: boom, onEnd: boom, onFail: boom };
    expect(await flow('f', (_, { run }) => run(() => 1))(undefined, { hooks })).toBe(1);
    expect(logged).toHaveBeenCalledTimes(6);
    expect((await failure(flow('f', () => Promise.reject('sold out'))(undefined, { hooks }))).message).toBe(
      'f: sold out',
    );
    expect(logged).toHaveBeenCalledTimes(10);
    await flow('f', () => {})(undefined, { hooks: { when: boom } });
    expect(logged).toHaveBeenCalledTimes(11);
    expect(logged).toHaveBeenLastCalledWith('A hook failed:', new Error('boom'));
    logged.mockRestore();
  });

  it('can leave out what they have no use for, also when they join later', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const records = new Map<string, unknown>();
    const journal: Journal = {
      id: '1',
      async record({ name }, work) {
        if (!records.has(name)) records.set(name, await work());
        return records.get(name);
      },
    };
    const runner = createRunner({ hooks: {}, journal: () => journal });
    const f = flow('f', async (_, { run }) => {
      await sleep(1); // so that the watcher is there for the steps
      await run(boom, undefined, { retry: { attempts: 2, delay: 0 } });
    });
    // The second time, the step comes back from the journal.
    for (let i = 0; i < 2; i++) {
      const running = failure(runner.run(f, undefined, { id: '1' }));
      runner.watch('1', {});
      await running;
    }
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("can't break the process either when they are async and fail", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fail = async () => boom();
    const hooks: Hook = { onStart: fail, onEnd: fail };
    await flow('f', () => {})(undefined, { hooks });
    await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(2));
    await failure(flow('f', boom)(undefined, { hooks: { onFail: fail } }));
    await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(3));
    await flow('f', () => {})(undefined, { hooks: { onStart: () => {} } }); // has nothing else to call
    expect(logged).toHaveBeenCalledTimes(3);
    logged.mockRestore();
  });

  describe('onFail', () => {
    /** Runs a flow, and returns the steps that onFail was told about. */
    const failuresToldTo = async (f: Flow<void, unknown>, signal = new AbortController().signal) => {
      const seen: [string, string][] = [];
      const hooks: Hook = { onFail: ({ path }, error) => seen.push([path.join(' > '), error.message]) };
      await f(undefined, { hooks, signal }).catch(() => {});
      return seen;
    };

    it('is told once, after the last try, for the failed step and each flow around it', async () => {
      const inner = flow('inner', (_, { run }) => run(boom, undefined, { retry: { attempts: 3, delay: 0 } }));
      const message = 'f > inner > boom: boom';
      expect(await failuresToldTo(flow('f', (_, { run }) => run(inner)))).toEqual([
        ['f > inner > boom', message],
        ['f > inner', message],
        ['f', message],
      ]);
    });

    it('is not told about a step that worked in the end, nor about a cancelled one', async () => {
      let calls = 0;
      const flaky = () => ++calls === 1 && boom();
      const retried = flow('f', (_, { run }) => run(flaky, undefined, { retry: { attempts: 2, delay: 0 } }));
      expect(await failuresToldTo(retried)).toEqual([]);
      const hang = flow('f', (_, { run }) => run(() => sleep(10_000)));
      expect(await failuresToldTo(hang, AbortSignal.timeout(5))).toEqual([]);
    });

    it('is not told about a failure that asResult handled, but about the steps inside it', async () => {
      const inner = flow('inner', (_, { run }) => run(boom));
      const seen = await failuresToldTo(flow('f', (_, { run }) => run(asResult(inner))));
      expect(seen.map(([path]) => path)).toEqual(['f > inner > boom']);
    });

    it('is told about an undo that failed', async () => {
      const seen = await failuresToldTo(
        flow('f', (_, { run }) => run(asResult(withUndo(() => sleep(1).then(boom), boom)))),
      );
      expect(seen.map(([path]) => path)).toEqual(['f > undo step']);
    });
  });

  it('runInside covers the undos of what had finished inside a failed step', async () => {
    const storage = new AsyncLocalStorage<string>();
    const hooks: Hook = { runInside: ({ name }, call) => storage.run(name, call) };
    const seen: (string | undefined)[] = [];
    const hold = withUndo(
      function hold() {},
      () => seen.push(storage.getStore()),
    );
    const both = flow('both', (_, { run }) => Promise.all([run(hold), run(() => sleep(5).then(boom))]));
    const watch: Hook = { onStart: ({ kind }) => kind === 'undo' && seen.push(storage.getStore()) };
    await failure(flow('f', (_, { run }) => run(both))(undefined, { hooks: [hooks, watch] }));
    expect(seen).toEqual(['both', 'undo hold']);
  });

  it('runInside can not fail a step, skip it or run it twice', async () => {
    const step = vi.fn(() => 1);
    for (const runInside of [() => {}, (_: unknown, call: () => void) => (call(), call())]) {
      expect(await flow('f', (_, { run }) => run(step))(undefined, { hooks: { runInside } })).toBe(1);
    }
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('runInside can be async without failing on its own when the step does', async () => {
    const hooks: Hook = { runInside: async (_, call) => call() };
    await flow('f', (_, { run }) => run(asResult(boom)))(undefined, { hooks }); // Vitest fails on an unhandled rejection
  });

  it('onRetry tells why and when a step is tried again, between one start and one end', async () => {
    const seen: unknown[] = [];
    const hooks: Hook = {
      when: ({ name }) => name === 'flaky',
      onStart: () => seen.push('start'),
      onRetry: ({ path }, { error, failures, delay }) => seen.push([path, error.message, failures, delay]),
      onEnd: (_, { ok }) => seen.push(ok),
    };
    let tries = 0;
    const flaky = async () => (++tries % 3 === 0 ? 'ok' : Promise.reject(new Error(`busy ${tries}`)));
    const f = flow('f', async (attempts: number, { run }) =>
      run(flaky, undefined, { retry: { attempts, delay: (failures) => failures } }),
    );
    await f(3, { hooks });
    expect(seen.splice(0)).toEqual([
      'start',
      [['f', 'flaky'], 'f > flaky: busy 1', 1, 1],
      [['f', 'flaky'], 'f > flaky: busy 2', 2, 2],
      true,
    ]);
    await failure(f(2, { hooks }));
    expect(seen).toEqual(['start', [['f', 'flaky'], 'f > flaky: busy 4', 1, 1], false]); // the last failure is no retry
    await flow('f', (_, { run }) => run(flaky, undefined, { retry: { attempts: 2, delay: 0 } }))(undefined, {
      hooks: { onEnd() {} },
    });
  });

  it('ms is how long the step took', async () => {
    const took: number[] = [];
    const hooks: Hook = { onEnd: (_, { ms }) => took.push(ms) };
    for (const next of [() => {}, boom]) {
      await flow('f', (_, { run }) => run(() => sleep(50).then(next)))(undefined, { hooks }).catch(() => {});
    }
    expect(took).toHaveLength(4);
    for (const ms of took) expect(ms).toSatisfy((n: number) => n > 45 && n < 200);
  });
});
