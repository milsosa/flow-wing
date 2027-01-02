import { describe, expect, it, vi } from 'vitest';
import { createRunner, flow, withUndo } from '../src/index.ts';
import type { Flow, FlowScope, Hook, Journal, Scope, StepInfo, Watcher } from '../src/index.ts';
import { OpenRuns } from '../src/internal/open-runs.ts';
import { boom, failure, sleep } from './helpers.ts';

const setUp = () => {
  const log: string[] = [];
  const runner = createRunner();
  const book = () => void log.push('reserve');
  const reserve = withUndo(book, () => void log.push('release'));
  const ship = async (ms: number, { signal }: Scope) => {
    await sleep(ms);
    if (!signal.aborted) log.push('ship');
  };
  const order = flow('order', async (ms: number, { run }) => {
    await run(reserve, undefined);
    await run(ship, ms);
    return 'done';
  });
  return { log, runner, order };
};

describe('createRunner', () => {
  const greet = flow('greet', (name: string, { run, context }: FlowScope<{ word: string }>) =>
    run(() => `${context.word} ${name}`),
  );

  it('gives a flow that a step calls by hand no hooks for who watches, because its run has them', async () => {
    const runner = createRunner();
    const counts: number[] = [];
    const countHooks = (_: void, { hooks }: Scope) => counts.push([hooks ?? []].flat().length);
    const inner = flow('inner', (_, { run }) => run(countHooks));
    const byHand = (_: void, scope: Scope) => runner.run(inner, undefined, scope);
    await runner.run(
      flow('outer', async (_, { run }) => {
        await run(countHooks);
        await run(byHand);
      }),
    );
    expect(counts).toEqual([1, 1]);
  });

  it('runs a flow with its options, and asks for the context that it needs', async () => {
    const runner = createRunner();
    expect(await runner.run(greet, 'Jane', { context: { word: 'hi' } })).toBe('hi Jane');
    const noContext = () => {
      // @ts-expect-error: the flow needs a context
      void runner.run(greet, 'Jane');
      // @ts-expect-error: the input is a string
      void runner.run(greet, 5, { context: { word: 'hi' } });
    };
    expect(noContext).toBeTypeOf('function');
  });

  it('tells its hooks about every run, together with those of the run, and once if they are the same', async () => {
    const recordingHooks = () => {
      const seen: string[] = [];
      const hooks: Hook = { onEnd: ({ path }) => seen.push(path.join(' > ')) };
      return { seen, hooks };
    };
    const app = recordingHooks();
    const own = recordingHooks();
    const runner = createRunner({ hooks: [app.hooks] });
    const f = flow('f', (_, { run }) => run(function step() {}));
    await runner.run(f, undefined, { hooks: [own.hooks, app.hooks] });
    expect([app.seen, own.seen]).toEqual([
      ['f > step', 'f'],
      ['f > step', 'f'],
    ]);
    await runner.run(f, undefined);
    expect(app.seen).toHaveLength(4);
  });

  it('gives each run a journal by its id, unless it brings its own, and an id of its own without a journal', async () => {
    const saved: string[] = [];
    const journalOf = vi.fn(
      (id: string): Journal => ({ id, record: ({ name }, work) => (saved.push(`${id}: ${name}`), work()) }),
    );
    const runner = createRunner({ journal: journalOf });
    const ids: unknown[] = [];
    const f: Flow<void, void> = flow('f', (_, { run }) =>
      run(function step(_: void, { id }: Scope) {
        ids.push(id);
      }),
    );
    await runner.run(f, undefined, { id: 'a' });
    await runner.run(f, undefined, { journal: journalOf('own') });
    expect(saved).toEqual(['a: f > step', 'own: f > step']);
    expect(journalOf.mock.calls).toEqual([['a'], ['own']]);
    const plain = createRunner();
    await plain.run(f);
    await plain.run(f);
    expect(ids.slice(0, 2)).toEqual(['a', 'own']);
    expect(new Set(ids).size).toBe(4);
  });

  it('rejects before anything runs when a runner with a journal gets no id and no journal of its own', async () => {
    const journalOf = vi.fn((id: string): Journal => ({ id, record: (_, work) => work() }));
    const body = vi.fn();
    const runner = createRunner({ journal: journalOf });
    const f = flow('f', body);
    for (const options of [undefined, { id: '' }]) {
      const promise = runner.run(f, undefined, options);
      expect(promise).toBeInstanceOf(Promise);
      const error = await failure(promise);
      expect(error.path).toEqual(['f']);
      expect(error.cause).toBeInstanceOf(TypeError);
      expect(error.message).toBe('f: a runner with a journal needs an id for each run, such as the id of the order');
    }
    expect(journalOf).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
  });

  it('rejects before anything runs when a run journal has no id or disagrees with id', async () => {
    const body = vi.fn();
    const record = vi.fn((_, work: () => Promise<unknown>) => work());
    const f = flow('f', body);
    const runner = createRunner();
    const mismatch = runner.run(f, undefined, { id: 'a', path: ['app'], journal: { id: 'b', record } });
    expect(mismatch).toBeInstanceOf(Promise);
    const mismatchError = await failure(mismatch);
    expect(mismatchError.path).toEqual(['app', 'f']);
    expect(mismatchError.cause).toBeInstanceOf(TypeError);
    expect(mismatchError.message).toBe("app > f: the run has the id 'a', but its journal is for 'b'");

    const missing = await failure(runner.run(f, undefined, { journal: { record } as unknown as Journal }));
    expect(missing.path).toEqual(['f']);
    expect(missing.cause).toBeInstanceOf(TypeError);
    expect(missing.message).toBe('f: a journal needs the id of its run, the one that the platform gives it');

    const wrongFromRunner = createRunner({ journal: () => ({ id: 'other', record }) });
    const wrongError = await failure(wrongFromRunner.run(f, undefined, { id: 'a' }));
    expect(wrongError.message).toBe("f: the run has the id 'a', but its journal is for 'other'");
    expect(body).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('does not save a flow that a step runs by hand, because the step is saved', async () => {
    const saved: string[] = [];
    const journalOf = vi.fn((id: string): Journal => ({ id, record: ({ name }, work) => (saved.push(name), work()) }));
    const runner = createRunner({ journal: journalOf });
    const keys: string[] = [];
    const note = (_: void, { idempotencyKey }: Scope) => (keys.push(idempotencyKey), 1);
    const inner = flow('inner', (_, { run }) => run(note));
    const byHand = (_: void, scope: Scope) => runner.run(inner, undefined, scope);
    const outer = flow('outer', (_, { run }) => run(byHand));
    expect(await runner.run(outer, undefined, { id: 'a' })).toBe(1);
    expect(saved).toEqual(['outer > byHand']);
    expect(keys).toEqual(['a > outer > byHand > inner > note']);
    expect(journalOf).toHaveBeenCalledExactlyOnceWith('a');

    // Also when the run brings a journal of its own.
    const own = createRunner();
    const viaRunner = (_: void, scope: Scope) => own.run(inner, undefined, scope);
    expect(
      await own.run(
        flow('outer', (_, { run }) => run(viaRunner)),
        undefined,
        { journal: { id: 'b', record: (_, work) => work() } },
      ),
    ).toBe(1);
    expect(keys.at(-1)).toBe('b > outer > viaRunner > inner > note');
  });
});

describe('watch', () => {
  const recordingHooks = () => {
    const seen: string[] = [];
    const note = (what: string) => (step: StepInfo) => void seen.push(`${what} ${step.name}`);
    const hooks: Watcher = {
      onStart: note('start'),
      onRetry: note('retry'),
      onEnd: note('end'),
      onReplay: note('replay'),
      onFail: note('fail'),
    };
    return { seen, hooks };
  };

  it('tells hooks what happens from now on, until they leave', async () => {
    const runner = createRunner();
    const stays = recordingHooks();
    const leaves = recordingHooks();
    const picky = recordingHooks();
    let leave: (() => void) | undefined;
    const first = () => {
      runner.watch('a', {}); // told nothing
      runner.watch('a', stays.hooks);
      leave = runner.watch('a', leaves.hooks);
      runner.watch('a', { ...picky.hooks, when: ({ name }) => name === 'last' });
      expect(runner.watch('b', stays.hooks)).toBeUndefined();
    };
    const second = () => leave?.();
    const f = flow('f', async (_, { run }) => {
      await run(first);
      await run(second);
      await run(
        function last() {
          boom();
        },
        undefined,
        { retry: { attempts: 2, delay: 0 } },
      );
    });
    await failure(runner.run(f, undefined, { id: 'a' }));
    expect(leaves.seen).toEqual(['end first', 'start second']);
    const last = ['start last', 'retry last', 'end last', 'fail last'];
    expect(picky.seen).toEqual(last);
    expect(stays.seen).toEqual(['end first', 'start second', 'end second', ...last, 'end f', 'fail f']);
    expect(runner.watch('a', stays.hooks)).toBeUndefined(); // it has ended
  });

  it('tells about a flow that a step runs by hand once', async () => {
    const runner = createRunner();
    const { seen, hooks } = recordingHooks();
    const inner = flow('inner', (_, { run }) => run(() => runner.watch('a', hooks)));
    const byHand = (_: void, scope: Scope) => runner.run(inner, undefined, scope);
    await runner.run(
      flow('outer', (_, { run }) => run(byHand)),
      undefined,
      { id: 'a' },
    );
    expect(seen).toEqual(['end step', 'end inner', 'end byHand', 'end outer']);
  });

  it('joins every open run with the id, also when another one has ended', async () => {
    const runner = createRunner();
    const onEnd = vi.fn();
    const wait = flow('wait', (ms: number, { run }) => run(sleep, ms));
    const runs = [1, 10, 10].map((ms) => runner.run(wait, ms, { id: 'a' }));
    await runs[0];
    runner.watch('a', { when: ({ name }) => name === 'wait', onEnd });
    await Promise.all(runs);
    expect(onEnd).toHaveBeenCalledTimes(2);
  });

  it('uses the id of a run journal to join it with watch', async () => {
    for (const hasJournal of [false, true]) {
      const journalOf = vi.fn((id: string): Journal => ({ id, record: (_, work) => work() }));
      const runner = createRunner(hasJournal ? { journal: journalOf } : {});
      const { seen, hooks } = recordingHooks();
      const first = () => void runner.watch('own', hooks);
      const second = () => {};
      const f = flow('f', async (_, { run }) => {
        await run(first);
        await run(second);
      });
      await runner.run(f, undefined, { journal: { id: 'own', record: (_, work) => work() } });
      expect(seen).toEqual(['end first', 'start second', 'end second', 'end f']);
      expect(journalOf).not.toHaveBeenCalled();
    }
  });

  it('tells about steps that come back from the journal, and how they ended', async () => {
    const records = new Map<string, unknown>();
    const journal = (id: string): Journal => ({
      id,
      async record({ name }, work) {
        if (!records.has(name)) records.set(name, await work());
        return records.get(name);
      },
    });
    const replays: unknown[] = [];
    const onReplay: Hook['onReplay'] = ({ path, kind }, result) =>
      replays.push([path.join(' > '), kind, result.ok ? result.value : result.error.message]);
    const runner = createRunner({ journal, hooks: { onReplay } });
    const { seen, hooks } = recordingHooks();
    const pay = withUndo(
      function pay() {
        return 'paid';
      },
      () => {},
    );
    const f = flow('f', async (_, { run }) => {
      runner.watch('a', hooks);
      runner.watch('a', {}); // told nothing
      await run(pay);
      await run(boom);
    });
    await failure(runner.run(f, undefined, { id: 'a' }));
    expect(replays).toEqual([]);
    seen.length = 0;
    await failure(runner.run(f, undefined, { id: 'a' }));
    expect(replays).toEqual([
      ['f > pay', 'step', 'paid'],
      ['f > boom', 'step', 'f > boom: boom'],
      ['f > undo pay', 'undo', undefined],
    ]);
    expect(seen).toEqual(['replay pay', 'replay boom', 'replay undo pay', 'end f', 'fail f']);
  });
});

describe('shutdown', () => {
  it('lets open runs end, starts no new ones, and takes no longer than they do', async () => {
    const { log, runner, order } = setUp();
    const open = runner.run(order, 30);
    const start = performance.now();
    const stopped = runner.shutdown();
    expect((await failure(runner.run(order, 0))).message).toBe('order: the app is shutting down');
    await stopped;
    expect(performance.now() - start).toBeLessThan(2000);
    expect(log).toEqual(['reserve', 'ship']);
    expect(await open).toBe('done');
  });

  it('cancels and undoes what takes too long, and waits for that', async () => {
    const { log, runner, order } = setUp();
    const open = failure(runner.run(order, 50));
    await runner.shutdown({ timeout: 5 });
    expect(log).toEqual(['reserve', 'release']);
    expect((await open).message).toBe('order > ship: the app is shutting down');
  });

  it('leaves a run with a journal as it is, because it carries on later', async () => {
    const { log, runner, order } = setUp();
    const journal: Journal = { id: 'run-1', record: (_, work) => work() };
    const open = runner.run(order, 50, { journal });
    await runner.shutdown({ timeout: 5 });
    expect(log).toEqual(['reserve']);
    expect(await open).toBe('done');
  });

  it('leaves a flow alone that a step of such a run calls by hand, or the step would be saved as failed', async () => {
    const { log, runner, order } = setUp();
    const records: unknown[] = [];
    const journal: Journal = {
      id: 'run-1',
      async record(_, work) {
        const record = await work();
        records.push(record);
        return record;
      },
    };
    const byHand = (_: void, scope: Scope) => runner.run(order, 50, scope);
    const inner = flow('inner', (_, { run }) => run(byHand));
    const innerByHand = (_: void, scope: Scope) => runner.run(inner, undefined, scope);
    const open = runner.run(
      flow('outer', (_, { run }) => run(innerByHand)),
      undefined,
      { journal },
    );
    await runner.shutdown({ timeout: 5 });
    expect(log).toEqual(['reserve']);
    expect(await open).toBe('done');
    expect(records).toEqual([{ ok: true, output: 'done' }]);
  });

  it('cancels a flow that a step calls by hand when nothing is saved', async () => {
    const { runner, order } = setUp();
    const byHand = (_: void, scope: Scope) => runner.run(order, 50, scope);
    const open = failure(flow('outer', (_, { run }) => run(byHand))());
    await sleep(1);
    await runner.shutdown({ timeout: 5 });
    expect((await open).message).toContain('the app is shutting down');
  });

  it('still obeys the signal of the caller, and still lets a step of an open run call a flow by hand', async () => {
    const { runner, order } = setUp();
    const reason = new Error('the visitor left');
    expect((await failure(runner.run(order, 50, { signal: AbortSignal.abort(reason) }))).cause).toBe(reason);

    const byHand = async (_: void, scope: Scope) => (await sleep(20), runner.run(order, 0, scope));
    const open = runner.run(
      flow('outer', (_, { run }) => run(byHand)),
      undefined,
    );
    await runner.shutdown();
    expect(await open).toBe('done');
  });

  it('waits for runs that fail too, for those of this app only, and can be called twice', async () => {
    const { runner } = setUp();
    const other = setUp();
    const open = failure(
      runner.run(
        flow('f', (_, { run }) => run(() => sleep(20).then(boom))),
        undefined,
      ),
    );
    const ended = vi.fn();
    const long = other.runner.run(other.order, 60).then(ended);
    await Promise.all([runner.shutdown(), runner.shutdown()]);
    expect((await open).message).toContain('boom');
    expect(ended).not.toHaveBeenCalled();
    await long;
    await runner.shutdown(); // nothing is open
    await expect(runner.shutdown({ timeout: NaN })).rejects.toThrow('timeout must be');
  });

  it('forgets a run once it has ended, so that memory does not grow', async () => {
    const openRuns = new OpenRuns();
    const options = { id: 'a', signal: undefined, isPartOfRun: false, canCarryOn: false };
    const open = openRuns.track('f', options, () => sleep(5));
    expect(openRuns.runsById.size).toBe(1);
    await open;
    await openRuns.track('f', options, () => Promise.reject(new Error('no'))).catch(() => {});
    expect(openRuns.runsById.size).toBe(0);
  });
});
