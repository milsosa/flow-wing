import { afterEach, describe, expect, it, vi } from 'vitest';
import { asResult, createFlow, each, flow, named, withUndo } from '../../src/index.ts';
import type { Flow, FlowError, Hook, Journal, JournalStep, Plugin, Scope, Step, StepOptions } from '../../src/index.ts';
import { boom, failure, sleep } from '../helpers.ts';

/** Keeps what it records as text, as a platform does. */
const memoryJournal = (id = 'run-1') => {
  const records = new Map<string, string>();
  const steps: JournalStep[] = [];
  const journal: Journal = {
    id,
    async record(step, work) {
      steps.push(step);
      if (!records.has(step.name)) records.set(step.name, JSON.stringify(await work()));
      return JSON.parse(records.get(step.name)!);
    },
  };
  return { journal, records, steps, names: () => [...records.keys()] };
};
/** Remembers nothing. */
const forgetful: Journal = { id: 'run-1', record: (_, work) => work() };
const charge = (n: number) => `paid ${n}`;

describe('journal', () => {
  it('saves each function called with run once, with all its tries, and undos, but no flow', async () => {
    const { journal, names } = memoryJournal();
    let tries = 0;
    const flaky = () => ++tries === 1 && boom();
    const inner = flow('inner', async (_, { run }) => {
      await run(
        withUndo(charge, () => {}),
        1,
      );
      await run(flaky, undefined, { retry: { attempts: 2, delay: 0 } });
    });
    const f = flow('f', async (_, { run }) => {
      await run(inner);
      await run(each(charge), [1, 2]);
      await run(asResult(boom));
      await run(boom);
    });
    await failure(f(undefined, { journal }));
    expect(names()).toEqual([
      'f > inner > charge',
      'f > inner > flaky',
      'f > each > [0]',
      'f > each > [1]',
      'f > boom',
      'f > boom #2',
      'f > inner > undo charge',
    ]);
  });

  describe('a step that was no longer needed', () => {
    const slow = () => sleep(50).then(() => 'slow');
    const stop = vi.fn();
    const fast = () => sleep(1).then(() => 'fast');
    const fails = () => sleep(1).then(boom);
    const nested = flow('nested', (_, { run }) => run(slow));
    /** Takes longer than the others to come back from the journal. */
    const deepFast = flow('1', (_, { run }) =>
      run(flow('2', (_, { run }) => run(flow('3', (_, { run }) => run(fast))))),
    );
    /** What a run does, and what it does again after a crash at its end. */
    const twice = async <Out>(start: Flow<void, Out>) => {
      const { journal } = memoryJournal();
      const run = () => start(undefined, { journal }).catch((error: FlowError) => error.message);
      return [await run(), await run()];
    };

    it.each([
      ['a step', slow],
      ['a flow', nested],
      ['a step with an undo', withUndo(slow, stop)],
    ])('does not win a race after a crash: %s', async (_, loser) => {
      const either = flow('either', (_, { run }) => Promise.race([run(loser), run(deepFast)]));
      expect(await twice(either)).toEqual(['fast', 'fast']);
    });

    it('is undone too when it ends while the flow does, before it is saved', async () => {
      const { journal, records } = memoryJournal();
      const slowToSave: Journal = {
        id: journal.id,
        async record(step, work) {
          const record = await work();
          if (step.name === 'f > hold') await sleep(20);
          return journal.record(step, () => Promise.resolve(record));
        },
      };
      const released: unknown[] = [];
      const hold = withUndo(
        function hold() {
          return 'held';
        },
        (_, { output }) => void released.push(output),
      );
      const f = flow('f', (_, { run }) => Promise.race([run(hold), run(fast)]));
      expect(await f(undefined, { journal: slowToSave })).toBe('fast');
      expect(released).toEqual(['held']);
      expect([...records.keys()]).toEqual(['f > fast', 'f > hold', 'f > undo hold']);
    });

    it.each([
      ['answers at once', 0],
      ['takes a moment', 1],
    ])('but what it did before is kept, also after a restart, with a journal that %s', async (_, ms) => {
      const { journal, records } = memoryJournal();
      const undo = vi.fn();
      const f = flow('f', (_, { run }) => {
        const loser = async () => {
          await run(withUndo(charge, undo), 1);
          await run(withUndo(charge, undo), 2);
          await run(slow);
        };
        return Promise.race([run(named('winner', () => sleep(10).then(() => 'won'))), loser()]);
      });
      expect(await f(undefined, { journal })).toBe('won');
      const again: Journal = {
        id: journal.id,
        record: (step, work) => sleep(ms).then(() => journal.record(step, work)),
      };
      expect(await f(undefined, { journal: ms ? again : journal })).toBe('won');
      expect(undo).not.toHaveBeenCalled();
      expect([...records.keys()]).toEqual(['f > charge', 'f > charge #2', 'f > winner', 'f > slow']);
    });

    it('fails the flow when it was saved meanwhile and can not be undone', async () => {
      const slowToSave: Journal = {
        id: 'run-1',
        record: async (step, work) => {
          const record = await work();
          if (step.name === 'f > charge') await sleep(20);
          return record;
        },
      };
      const f = flow('f', (_, { run }) => Promise.race([run(withUndo(charge, boom), 1), run(fast)]));
      const { message, undoErrors } = await failure(f(undefined, { journal: slowToSave }));
      expect(message).toContain('could not undo a step that was no longer needed');
      expect(undoErrors.map((error) => error.message)).toEqual(['f > undo charge: boom']);
    });

    it('is undone too when the run is cancelled before it is saved', async () => {
      const saving: Journal = {
        id: 'run-1',
        record: (_, work) => work().then((record) => sleep(20).then(() => record)),
      };
      const undo = vi.fn();
      const f = flow('f', (_, { run }) => run(withUndo(charge, undo), 1));
      await failure(f(undefined, { journal: saving, signal: AbortSignal.timeout(10) }));
      expect(undo).toHaveBeenCalledOnce();
    });

    it('does not hide which step failed', async () => {
      const both = flow('both', (_, { run }) => Promise.all([run(slow), run(fails)]));
      expect(await twice(both)).toEqual(['both > fails: boom', 'both > fails: boom']);
      expect(
        await twice(
          flow('f', (_, { run }) =>
            run(
              each((i: number) => (i ? fails() : slow())),
              [0, 1],
            ),
          ),
        ),
      ).toEqual(['f > each > [1]: boom', 'f > each > [1]: boom']);
    });

    it('is another case than a cancelled run, which ends the same way again without waiting', async () => {
      const { journal } = memoryJournal();
      const f = flow('f', (_, { run }) => run(nested));
      const stopped = f(undefined, { journal, signal: AbortSignal.timeout(5) });
      const message = (await failure(stopped)).message;
      expect((await failure(f(undefined, { journal }))).message).toBe(message);
    });

    it.each([
      ['a step', boom],
      ['a flow', flow('undo', (_, { run }) => run(slow, undefined, { timeout: 1 }))],
    ])('fails in the same way again when it could not be undone: %s', async (_, undo) => {
      const inner = flow('inner', (_, { run }) => Promise.race([run(withUndo(slow, undo)), run(fast)]));
      const { journal, records } = memoryJournal();
      const first = await failure(inner(undefined, { journal }));
      expect(first.undoErrors[0]?.message).toMatch(/undo slow.*: (boom|took longer than 1 ms)$/);
      expect([...records.values()].filter((record) => record.includes('unneeded'))).toHaveLength(1);
      expect((await failure(inner(undefined, { journal }))).undoErrors[0]?.message).toBe(first.undoErrors[0]?.message);
    });
  });

  describe('a run that was cancelled stays cancelled when it starts again', () => {
    const hangs = () => new Promise<string>(() => {});
    const next = vi.fn();
    afterEach(() => next.mockClear());
    /** Cancels a run after a moment, and starts it again. */
    const cancelAndStartAgain = async (start: Flow<void, unknown>) => {
      const { journal } = memoryJournal();
      const first = await failure(start(undefined, { journal, signal: AbortSignal.timeout(10) }));
      const again = await failure(start(undefined, { journal }));
      expect(again.message).toBe(first.message);
      expect(again.path).toEqual(first.path);
      expect(next).not.toHaveBeenCalled();
    };

    it('when asResult turned the failure into a value', () =>
      cancelAndStartAgain(
        flow('f', async (_, { run }) => {
          await run(asResult(hangs));
          await run(next, undefined);
        }),
      ));

    it('when the flow caught the failure', () =>
      cancelAndStartAgain(
        flow('f', async (_, { run }) => {
          await run(hangs).catch(() => {});
          await run(next, undefined);
        }),
      ));

    it('and the error says which step was cut short, also when the flow went on after it', async () => {
      const f = flow('f', async (_, { run }) => {
        await run(hangs).catch(() => {});
        await run(next, undefined);
      });
      const { path } = await failure(f(undefined, { journal: forgetful, signal: AbortSignal.timeout(5) }));
      expect(path).toEqual(['f', 'hangs']);
    });

    it('and a flow in it that caught that does not count as done', async () => {
      const ends: [string, boolean][] = [];
      const hooks: Hook = { onEnd: ({ name }, { ok }) => ends.push([name, ok]) };
      const inner = flow('inner', (_, { run }) => run(hangs).catch(() => 'never mind'));
      const f = flow('f', (_, { run }) => run(inner));
      await failure(f(undefined, { journal: forgetful, hooks, signal: AbortSignal.timeout(5) }));
      expect(ends).toEqual([
        ['hangs', false],
        ['inner', false],
        ['f', false],
      ]);
    });

    it('when a flow inside it was running', () => {
      const inner = flow('inner', async (_, { run }) => {
        await run(asResult(hangs));
        await run(next, undefined);
      });
      return cancelAndStartAgain(
        flow('f', async (_, { run }) => {
          await run(asResult(inner));
          await run(next, undefined);
        }),
      );
    });

    it('and is undone if the process died before that', async () => {
      const { journal, records } = memoryJournal();
      const refund = vi.fn();
      const f = flow('f', async (_, { run }) => {
        await run(withUndo(charge, refund), 1);
        await run(asResult(hangs));
        await run(next, undefined);
      });
      await failure(f(undefined, { journal, signal: AbortSignal.timeout(10) }));
      records.delete('f > undo charge');
      await failure(f(undefined, { journal }));
      expect(refund).toHaveBeenCalledTimes(2);
      expect(next).not.toHaveBeenCalled();
    });

    it('but only the flow that took too long stops, and the flow around it carries on', async () => {
      const { journal } = memoryJournal();
      const inner = flow('inner', async (_, { run }) => {
        await run(asResult(hangs));
        await run(next, undefined);
      });
      const after = vi.fn(() => 'after');
      const f = flow('f', async (_, { run }) => {
        const result = await run(asResult(inner), undefined, { timeout: 10 });
        return [result.ok, await run(after)];
      });
      expect(await f(undefined, { journal })).toEqual([false, 'after']);
      expect(await f(undefined, { journal })).toEqual([false, 'after']);
      expect(next).not.toHaveBeenCalled();
      expect(after).toHaveBeenCalledOnce();
    });

    it('but only the flow that a plugin stopped stops, and the flow around it carries on', async () => {
      const { journal } = memoryJournal();
      const stopAfter: Plugin<number> = {
        run: (ms, step) => step.execute(AbortSignal.timeout(ms)),
      };
      const app = createFlow({ plugins: { stopAfter } });
      const inner = app('inner', async (_, { run }) => {
        await run(asResult(hangs));
        await run(next, undefined);
      });
      const f = app('f', async (_, { run }) => (await run(asResult(inner), undefined, { stopAfter: 10 })).ok);
      expect(await f(undefined, { journal })).toBe(false);
      expect(await f(undefined, { journal })).toBe(false);
      expect(next).not.toHaveBeenCalled();
    });

    it('but not if the timeout that cancelled it is gone', async () => {
      const { journal } = memoryJournal();
      const stops = flow('inner', async (_, { run }) => (await run(asResult(hangs))).ok);
      const f = (options: StepOptions) => flow('f', (_, { run }) => run(stops, undefined, options));
      await failure(f({ timeout: 10 })(undefined, { journal }));
      expect(await f({})(undefined, { journal })).toBe(false);
    });

    it('also in the undo of an undo, where only that undo took too long', async () => {
      const { journal } = memoryJournal();
      const f = flow('f', async (_, { run }) => {
        await run(
          withUndo(
            charge,
            withUndo(hangs, () => {}),
            { timeout: 10 },
          ),
          1,
        );
        await run(boom);
      });
      const messages = async () => (await failure(f(undefined, { journal }))).undoErrors.map(({ message }) => message);
      const first = await messages();
      expect(first).toEqual([expect.stringContaining('took longer than 10 ms')]);
      expect(await messages()).toEqual(first);
    });

    it('and so does a step that an undo calls by hand with a signal of its own', async () => {
      const { journal } = memoryJournal();
      const results: unknown[] = [];
      const undo = async (_: number, scope: Scope) =>
        results.push(
          (await failure(named('ask', charge)(1, { ...scope, signal: AbortSignal.abort(new Error('no')) }))).message,
        );
      const f = flow('f', async (_, { run }) => {
        await run(withUndo(charge, undo), 1);
        await run(boom);
      });
      expect((await failure(f(undefined, { journal }))).undoErrors).toEqual([]);
      expect(results).toEqual(['f > undo charge > ask: no']);
    });

    it('and an undo that failed fails again', async () => {
      const { journal } = memoryJournal();
      const f = flow('f', async (_, { run }) => {
        await run(withUndo(charge, boom), 1);
        await run(boom);
      });
      const messages = async () => (await failure(f(undefined, { journal }))).undoErrors.map(({ message }) => message);
      expect(await messages()).toEqual(['f > undo charge: boom']);
      expect(await messages()).toEqual(['f > undo charge: boom']);
    });

    it('and a flow that took too long is tried again as before', async () => {
      const { journal } = memoryJournal();
      let tries = 0;
      const slowOnce = vi.fn(() => (++tries === 1 ? hangs() : 'done'));
      const inner = flow('inner', async (_, { run }) => run(slowOnce));
      const f = flow('f', (_, { run }) => run(inner, undefined, { timeout: 10, retry: { attempts: 2, delay: 0 } }));
      expect(await f(undefined, { journal })).toBe('done');
      expect(await f(undefined, { journal })).toBe('done');
      expect(slowOnce).toHaveBeenCalledTimes(2);
    });
  });

  describe('a run that died before its undos were done undoes the rest when it starts again', () => {
    const fast = () => sleep(1).then(() => 'fast');
    const slow = () => sleep(40);
    const fails = () => sleep(40).then(boom);
    /** Each of its steps is saved long before the flow beside it ends. */
    const makeCheckout = () => {
      const undone: number[] = [];
      const book = withUndo(charge, (n) => void undone.push(n));
      const checkout = flow('checkout', async (_, { run }) => {
        await run(fast);
        await run(book, 1);
        await Promise.resolve();
        await run(flow('extras', (_, { run }) => run(each(book, { concurrency: 1 }), [2, 3])));
        await run(book, 4);
        await run(slow);
        await run(slow);
      });
      return { checkout, undone };
    };
    /** Runs it, forgets that anything was undone, and runs it again with a journal that takes a while. */
    const dieAndStartAgain = async (start: Flow<void, unknown>, undone: number[], signal?: AbortSignal) => {
      const { journal, records } = memoryJournal();
      const how = (run: Promise<unknown>) => run.catch((error: FlowError) => error.message);
      const first = await how(start(undefined, { journal, ...(signal && { signal }) }));
      expect(undone.splice(0)).toEqual([4, 3, 2, 1]);
      for (const name of records.keys()) if (name.includes('undo')) records.delete(name);
      const slowJournal: Journal = {
        id: journal.id,
        record: (step, work) => sleep(1).then(() => journal.record(step, work)),
      };
      expect(await how(start(undefined, { journal: slowJournal }))).toBe(first);
      expect(undone).toEqual([4, 3, 2, 1]);
    };

    it('when another flow failed', () => {
      const { checkout, undone } = makeCheckout();
      return dieAndStartAgain(
        flow('f', (_, { run }) => Promise.all([run(fails), run(checkout)])),
        undone,
      );
    });

    it('when another step won the race', () => {
      const { checkout, undone } = makeCheckout();
      return dieAndStartAgain(
        flow('f', (_, { run }) => Promise.race([run(named('wins', () => sleep(40).then(() => 'won'))), run(checkout)])),
        undone,
      );
    });

    it.each([
      ['answers at once', 0],
      ['takes a moment', 1],
    ])('when its code was just between two steps, with a journal that %s', async (_, ms) => {
      const { journal, records } = memoryJournal();
      const again: Journal = {
        id: journal.id,
        record: (step, work) => sleep(ms).then(() => journal.record(step, work)),
      };
      const undo = vi.fn<(n: number) => void>();
      const f = flow('f', (_, { run }) => {
        const other = async () => {
          await run(fast);
          for (let i = 0; i < 20; i++) await Promise.resolve();
          for (const n of [1, 2, 3]) await run(withUndo(charge, undo), n);
          await run(slow);
        };
        return Promise.all([run(named('fails', () => sleep(20).then(boom))), other()]);
      });
      await failure(f(undefined, { journal }));
      for (const name of records.keys()) if (name.includes('undo')) records.delete(name);
      await failure(f(undefined, { journal: ms ? again : journal }));
      expect(undo.mock.calls.map(([n]) => n)).toEqual([3, 2, 1, 3, 2, 1]);
    });

    it('when the run was cancelled', () => {
      const { checkout, undone } = makeCheckout();
      const hangs = () => new Promise(() => {});
      return dieAndStartAgain(
        flow('f', (_, { run }) => Promise.all([run(hangs), run(checkout)])),
        undone,
        AbortSignal.timeout(40),
      );
    });

    it('when a plugin goes around the flow, which takes no lock for that', async () => {
      const { checkout, undone } = makeCheckout();
      const locks = vi.fn();
      const lock: Plugin<boolean> = {
        run(_, step) {
          locks();
          return step.execute();
        },
      };
      const app = createFlow({ plugins: { lock } });
      const late = app('late', async (_, { run }) => {
        await run(fast);
        await run(checkout, undefined, { lock: true });
      });
      await dieAndStartAgain(
        app('f', (_, { run }) => Promise.all([run(fails), run(late)])),
        undone,
      );
      expect(locks).toHaveBeenCalledOnce();
    });
  });

  describe('after a cancel', () => {
    /** Starts one more flow and one more step, whatever happened before. */
    const goesOn = (wait: () => Promise<unknown>, next: () => unknown) =>
      flow('f', async (_, { run }) => {
        await run(charge, 1);
        await wait();
        const inner = flow('inner', (_, { run }) => run(named('first', next)));
        await run(inner).catch(() => {});
        await run(named('second', next));
      });

    it('starts no new work, and saves that it was cancelled', async () => {
      const { journal, names } = memoryJournal();
      const next = vi.fn();
      const started: string[] = [];
      const hooks: Hook = { onStart: ({ name }) => started.push(name) };
      const controller = new AbortController();
      const f = goesOn(async () => controller.abort(new Error('closed the tab')), next);
      const { message } = await failure(f(undefined, { journal, hooks, signal: controller.signal }));
      expect(message).toContain('closed the tab');
      expect(names()).toEqual(['f > charge', 'f > inner > first', 'f > second']);
      expect(started).toEqual(['f', 'charge', 'inner']);
      // So it's still cancelled when it starts again.
      const again = goesOn(async () => {}, next);
      expect((await failure(again(undefined, { journal }))).message).toContain('closed the tab');
      expect(next).not.toHaveBeenCalled();
    });

    it('does not undo a step that never started, also after a restart', async () => {
      const { journal } = memoryJournal();
      const undo = vi.fn();
      const controller = new AbortController();
      const f = flow('f', async (_, { run }) => {
        await run(named('cancel', () => controller.abort())).catch(() => {});
        await run(withUndo(charge, undo), 1);
      });
      await failure(f(undefined, { journal, signal: controller.signal }));
      await failure(f(undefined, { journal }));
      expect(undo).not.toHaveBeenCalled();
    });

    it('undoes what was done before a crash, also when the cancel came while the app was down', async () => {
      const { journal, records } = memoryJournal();
      const undone: number[] = [];
      const book = withUndo(charge, (n) => void undone.push(n));
      const inner = flow('inner', (_, { run }) => run(book, 2));
      const f = flow('f', async (_, { run }) => {
        await run(book, 1);
        await run(inner);
        await run(boom);
      });
      await failure(f(undefined, { journal }));
      for (const name of records.keys()) if (/undo|boom/.test(name)) records.delete(name);
      undone.length = 0;
      await failure(f(undefined, { journal, signal: AbortSignal.abort(new Error('closed the tab')) }));
      expect(undone).toEqual([2, 1]);
    });

    it('still fails a flow that took too long while its last step was being saved', async () => {
      const slowToSave: Journal = {
        id: 'run-1',
        record: (_, work) => work().then((record) => sleep(20).then(() => record)),
      };
      const inner = flow('inner', (_, { run }) => run(charge, 1));
      const f = flow('f', (_, { run }) => run(inner, undefined, { timeout: 5 }));
      expect((await failure(f(undefined, { journal: slowToSave }))).message).toBe('f > inner: took longer than 5 ms');
    });

    it('can still undo with a flow', async () => {
      const refund = vi.fn();
      const f = flow('f', async (_, { run }) => {
        await run(
          withUndo(
            charge,
            flow('undo', (n: number, { run }) => run(refund, n)),
          ),
          1,
        );
        await run(boom);
      });
      expect((await failure(f(undefined, { journal: memoryJournal().journal }))).undoErrors).toEqual([]);
      expect(refund).toHaveBeenCalledOnce();
    });

    it('saves nothing once the run has ended', async () => {
      const { journal, names } = memoryJournal();
      const next = vi.fn();
      const f = goesOn(() => sleep(20), next);
      await failure(f(undefined, { journal, signal: AbortSignal.timeout(5) }));
      await sleep(30);
      expect(names()).toEqual(['f > charge']);
      expect(next).not.toHaveBeenCalled();
    });

    it('gets back a saved step, also when it was between two steps, and undoes it', async () => {
      const { journal } = memoryJournal();
      const undo = vi.fn();
      const controller = new AbortController();
      let cancel = () => {};
      const f = flow('f', async (_, { run }) => {
        await run(charge, 1);
        cancel();
        await Promise.resolve();
        await run(withUndo(charge, undo), 2);
      });
      await f(undefined, { journal });
      cancel = () => controller.abort();
      await failure(f(undefined, { journal, signal: controller.signal }));
      expect(undo).toHaveBeenCalledOnce();
    });
  });

  it('ends a flow at once when none of its steps is left, or the order in a race would change', async () => {
    const inner = flow('inner', (_, { run }) => run(charge, 1));
    const f = flow('f', (_, { run }) => {
      const later = sleep(0);
      return Promise.race([run(inner), later]);
    });
    expect(await f(undefined, { journal: memoryJournal().journal })).toBe('paid 1');
  });

  it('takes the record of another process that was first, also when that one failed', async () => {
    const other: Journal = {
      id: 'run-1',
      record: (_, work) => work().then(() => ({ ok: false, error: { name: 'Error', message: 'refused' } })),
    };
    const { message } = await failure(flow('f', (_, { run }) => run(charge, 1))(undefined, { journal: other }));
    expect(message).toBe('f > charge: refused');
  });

  it('numbers the calls of one step, from the start in each run', async () => {
    const { journal, names } = memoryJournal();
    const f = flow('f', async (_, { run }) => {
      let last = '';
      for (let i = 1; i <= 3; i++) last = await run(charge, i);
      return last;
    });
    for (let i = 0; i < 2; i++) expect(await f(undefined, { journal })).toBe('paid 3');
    expect(names()).toEqual(['f > charge', 'f > charge #2', 'f > charge #3']);
  });

  it('names a step by who calls it, so that outputs stay apart however fast the steps are', async () => {
    const { journal } = memoryJournal();
    const times: Record<string, number> = { A: 20, B: 0 };
    const load = async (name: string) => (await sleep(times[name]!), name);
    const send = async (loaded: string) => loaded;
    const pay = flow('pay', async (name: string, { run }) => run(send, await run(load, name)));
    const slowly = each(load, { concurrency: 1 });
    const f = flow('f', (_, { run }) =>
      Promise.all([run(pay, 'A'), run(pay, 'B'), run(slowly, ['A', 'A']), run(slowly, ['B', 'B'])]),
    );
    const expected = ['A', 'B', ['A', 'A'], ['B', 'B']];
    for (let i = 0; i < 2; i++) expect(await f(undefined, { journal })).toEqual(expected);
  });

  describe('needs a name for each step, or a changed flow would get back the output of another one', () => {
    const makeStep = () => () => 1;
    const needsName =
      "f > step: a run with a journal needs a name for each step: use a named function, or named('loadUser', fn)";

    it.each<[string, Step<undefined, unknown>]>([
      ['a step', makeStep()],
      ['one with an undo', withUndo(makeStep(), boom)],
      ['one whose failure is a value', asResult(makeStep())],
      ['one with an empty name', named('', () => 1)],
    ])('and refuses %s without one before it starts', async (_, step) => {
      const { journal, names } = memoryJournal();
      const f = flow('f', (_, { run }) => run(step));
      const error = await failure(f(undefined, { journal }));
      expect(error.message).toBe(needsName);
      expect(error.cause).toBeInstanceOf(TypeError);
      expect(names()).toEqual([]);
      expect(await f()).toBeDefined();
    });

    it('also when a step calls it by hand', async () => {
      const { journal, names } = memoryJournal();
      const undo = vi.fn();
      const outer = (_: undefined, scope: Scope) => withUndo(makeStep(), undo)(undefined, scope);
      const f = flow('f', (_, { run }) => run(outer));
      expect((await failure(f(undefined, { journal }))).message).toBe(needsName.replace('f >', 'f > outer >'));
      expect(names()).toEqual(['f > outer']);
      expect(undo).not.toHaveBeenCalled();
    });

    it('but not inside each, which names it by its item', async () => {
      const { journal, names } = memoryJournal();
      await flow('f', (_, { run }) => run(each(makeStep()), [1, 2]))(undefined, { journal });
      expect(names()).toEqual(['f > each > [0]', 'f > each > [1]']);
    });
  });

  it('names an undo by its step, so that each runs once however the steps ended', async () => {
    const { journal } = memoryJournal();
    const refunds: string[] = [];
    let alive = true;
    const crashing: Journal = {
      id: journal.id,
      async record(step, work) {
        if (!alive) return new Promise(() => {});
        const record = await journal.record(step, work);
        alive = refunds.length !== 1; // the process stops after the first refund
        return alive ? record : new Promise(() => {});
      },
    };
    const charge = async (name: string) => (await sleep(name === 'A' ? 20 : 0), name);
    const pay = withUndo(charge, (name) => void refunds.push(name));
    const f = flow('f', async (_, { run }) => {
      await Promise.all([run(pay, 'A'), run(pay, 'B')]);
      await run(boom);
    });
    void f(undefined, { journal: crashing });
    await vi.waitUntil(() => !alive);
    await failure(f(undefined, { journal }));
    expect(refunds.sort()).toEqual(['A', 'B']);
  });

  it('saves an undo once, with all its tries', async () => {
    const { journal, names } = memoryJournal();
    const refund = vi
      .fn(boom)
      .mockImplementationOnce(boom)
      .mockImplementation(() => undefined as never);
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(charge, refund, { retry: { attempts: 2, delay: 0 } }), 1);
      boom();
    });
    await failure(f(undefined, { journal }));
    expect([refund.mock.calls.length, names()]).toEqual([2, ['f > charge', 'f > undo charge']]);
  });

  it('keeps the inner path and a failed undo when a step calls another flow by hand', async () => {
    const inner = flow('inner', async (_, { run }) => {
      await run(withUndo(charge, boom), 1);
      await run(boom);
    });
    const byHand = (_: void, scope: Scope) => inner(undefined, scope);
    const f = flow('f', (_, { run }) => run(byHand));
    const plain = await failure(f());
    const saved = await failure(f(undefined, { journal: forgetful }));
    expect([saved.message, saved.undoErrors.length]).toEqual([plain.message, 1]);
    const deeper = flow('g', (_, { run }) =>
      run(function byHand(_: void, scope: Scope) {
        return flow('inner', (__, { run }) => run(boom))(undefined, scope);
      }),
    );
    expect((await failure(deeper(undefined, { journal: forgetful }))).message).toBe(
      `g > byHand > inner > ${boom.name}: boom`,
    );
  });

  it('keeps a failed undo of a step that another one calls directly', async () => {
    const pay = async (amount: number, scope: Scope) => {
      await withUndo(charge, boom)(amount, scope);
      throw new Error('no receipt');
    };
    const error = await failure(flow('f', (_, { run }) => run(pay, 5))(undefined, { journal: forgetful }));
    expect(error.undoErrors).toHaveLength(1);
  });

  it('uses what was saved, without calling the step, its plugins or its hooks', async () => {
    const { journal } = memoryJournal();
    const calls: string[] = [];
    const note: Plugin<true> = { run: (_, step) => (calls.push('plugin'), step.execute()) };
    const hooks: Hook = { onStart: ({ name }) => calls.push(`start ${name}`) };
    const step = () => calls.push('step');
    const f = createFlow({ plugins: { note } })('f', (_, { run }) => run(step, undefined, { note: true }));
    await f(undefined, { journal, hooks });
    expect(calls.splice(0)).toEqual(['start f', 'plugin', 'start step', 'step']);
    expect(await f(undefined, { journal, hooks })).toBe(4);
    expect(calls).toEqual(['start f']);
  });

  it('records a failure as data, so a step that failed stays failed, with its name, message and path', async () => {
    const { journal } = memoryJournal();
    const recorded: unknown[] = [];
    const watch: Journal = {
      id: journal.id,
      record: async (step, work) => recorded.at(recorded.push(await journal.record(step, work)) - 1),
    };
    class Declined extends Error {
      override readonly name = 'Declined';
    }
    const original = new Declined('no funds');
    const pay = vi.fn().mockRejectedValueOnce(original).mockResolvedValue('paid');
    const f = flow('f', (_, { run }) => run(pay, undefined, { retry: false }));
    const first = await failure(f(undefined, { journal: watch }));
    const again = await failure(f(undefined, { journal: watch }));
    expect(pay).toHaveBeenCalledOnce();
    expect(recorded[0]).toEqual({ ok: false, error: { name: 'Declined', message: 'no funds' } });
    expect(first.cause).toBe(original); // with its stack
    expect(again.cause).toMatchObject({ name: 'Declined', message: 'no funds' });
    expect([again.message, again.path]).toEqual([first.message, first.path]);
  });

  it('records something else than an error that was thrown', async () => {
    const { journal, records } = memoryJournal();
    const reserve = () => Promise.reject('sold out');
    const f = flow('f', (_, { run }) => run(reserve, undefined));
    for (let i = 0; i < 2; i++)
      expect((await failure(f(undefined, { journal }))).message).toBe('f > reserve: sold out');
    expect(records.get('f > reserve')).toBe('{"ok":false,"error":{"name":"Error","message":"sold out"}}');
  });

  it('records where a flow failed that a step called by hand, and what could not be undone', async () => {
    const callFlow = (_: void, scope: Scope) => flow('inner', (__, { run }) => run(boom))(undefined, scope);
    const failToUndo = async (_: void, scope: Scope) => {
      await withUndo(charge, boom)(5, scope);
      throw new Error('no receipt');
    };
    for (const [step, expected] of [
      [callFlow, `inner > ${boom.name}: boom`],
      [failToUndo, 'no receipt; could not undo:'],
    ] as const) {
      const { journal } = memoryJournal();
      const f = flow('f', (_, { run }) => run(step));
      await failure(f(undefined, { journal }));
      const again = await failure(f(undefined, { journal }));
      expect(again.message).toContain(expected);
      expect(again.cause).toMatchObject({ name: 'FlowError' });
    }
  });

  it('runs the step once when the platform tries again because it could not save', async () => {
    const pay = vi.fn(() => 'paid');
    const journal: Journal = { id: 'run-1', record: async (_, work) => (await work(), work()) };
    expect(await flow('f', (_, { run }) => run(pay))(undefined, { journal })).toBe('paid');
    expect(pay).toHaveBeenCalledOnce();
  });

  it('starts names with the path that the run was given', async () => {
    const { journal, names } = memoryJournal();
    await flow('f', (_, { run }) => run(charge, 1))(undefined, { journal, path: ['app', 'jobs'] });
    expect(names()).toEqual(['app > jobs > f > charge']);
  });

  it('gives each call a position, the same one in each run', async () => {
    const { journal, steps } = memoryJournal();
    const inner = flow('inner', async (_, { run }) => {
      await run(
        withUndo(charge, () => {}),
        1,
      );
      await run(charge, 2);
    });
    const f = flow('f', async (_, { run }) => {
      await run(charge, 0);
      await run(inner);
      await run(each(charge), [1, 2]);
      boom();
    });
    await failure(f(undefined, { journal }));
    const first = steps.splice(0);
    expect(first).toEqual([
      { position: '1.1', name: 'f > charge', kind: 'step' },
      { position: '1.2.2', name: 'f > inner > charge', kind: 'step' },
      { position: '1.2.3', name: 'f > inner > charge #2', kind: 'step' },
      { position: '1.3.1', name: 'f > each > [0]', kind: 'step' },
      { position: '1.3.2', name: 'f > each > [1]', kind: 'step' },
      { position: '1.2.1', name: 'f > inner > undo charge', kind: 'undo' },
    ]);
    await failure(f(undefined, { journal }));
    expect(steps).toEqual(first);
  });

  it('lets a journal notice that the code has changed, before anything else runs', async () => {
    const names = new Map<string, string>();
    const { journal } = memoryJournal();
    const strict: Journal = {
      id: journal.id,
      async record(step, work) {
        const before = names.get(step.position) ?? step.name;
        if (before !== step.name) throw new Error(`it did "${before}", and now it is "${step.name}"`);
        names.set(step.position, step.name);
        return journal.record(step, work);
      },
    };
    const ship = vi.fn();
    const before = flow('f', async (_, { run }) => {
      await run(charge, 1);
      await run(charge, 2);
    });
    const after = flow('f', async (_, { run }) => {
      await run(charge, 1);
      await run(ship, undefined);
    });
    await before(undefined, { journal: strict });
    await before(undefined, { journal: strict });
    const { message } = await failure(after(undefined, { journal: strict }));
    expect(message).toContain('it did "f > charge #2", and now it is');
    expect(ship).not.toHaveBeenCalled();
  });

  it('fails the run with the path of the step if the journal fails', async () => {
    const refund = vi.fn();
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(charge, refund), 1);
      await run(function ship() {});
    });
    for (const broken of ['f > charge', 'f > ship', 'f > undo charge']) {
      const journal: Journal = {
        id: 'run-1',
        async record({ name }, work) {
          const record = await work();
          if (name === broken || (broken === 'f > undo charge' && name === 'f > ship'))
            throw new Error(`no space for ${name}`);
          return record;
        },
      };
      const { message } = await failure(f(undefined, { journal }));
      expect(message).toContain(`${broken}: no space for ${broken}`);
    }
    expect(refund).toHaveBeenCalledTimes(3);
  });
});

it('the id of the run reaches steps, hooks and flows inside', async () => {
  const ids: unknown[] = [];
  const hooks: Hook = { onStart: ({ id }) => ids.push(id) };
  const step = (_: void, { id }: { id?: string | undefined }) => ids.push(id);
  const inner = flow('inner', (_, { run }) => run(step));
  const f = flow('f', (_, { run }) => run(inner));
  await f(undefined, { id: 'order-1', hooks });
  expect(ids).toEqual(Array(4).fill('order-1'));
});

describe('the id of a journal', () => {
  it('becomes the id of the run, and the same id option next to it is fine', async () => {
    const seen: [string, string][] = [];
    const hooks: Hook = { onStart: ({ id, idempotencyKey }) => void seen.push([id, idempotencyKey]) };
    const pay = (_: void, { id, idempotencyKey }: Scope) => void seen.push([id, idempotencyKey]);
    const f = flow('f', (_, { run }) => run(pay));
    const journal: Journal = { id: 'order-42', record: (_, work) => work() };
    await f(undefined, { journal, hooks });
    expect(seen.splice(0)).toEqual([
      ['order-42', 'order-42 > f'],
      ['order-42', 'order-42 > f > pay'],
      ['order-42', 'order-42 > f > pay'],
    ]);
    await f(undefined, { id: 'order-42', journal });
    expect(seen).toEqual([['order-42', 'order-42 > f > pay']]);
  });

  it('rejects before anything runs when the id option differs from the journal id', async () => {
    const body = vi.fn();
    const record = vi.fn((_, work: () => Promise<unknown>) => work());
    const f = flow('f', body);
    const promise = f(undefined, { id: 'a', path: ['app'], journal: { id: 'b', record } });
    expect(promise).toBeInstanceOf(Promise);
    const error = await failure(promise);
    expect(error.path).toEqual(['app', 'f']);
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(error.message).toBe("app > f: the run has the id 'a', but its journal is for 'b'");
    expect(body).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['missing', undefined],
    ['empty', ''],
  ])('rejects before anything runs when the journal id is %s', async (_, id) => {
    const body = vi.fn();
    const record = vi.fn((_, work: () => Promise<unknown>) => work());
    const f = flow('f', body);
    const journal = (id === undefined ? { record } : { id, record }) as unknown as Journal;
    const promise = f(undefined, { journal });
    expect(promise).toBeInstanceOf(Promise);
    const error = await failure(promise);
    expect(error.path).toEqual(['f']);
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(error.message).toBe('f: a journal needs the id of its run, the one that the platform gives it');
    expect(body).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('stays the id when a step calls another flow by hand with its scope', async () => {
    const seen: [string, string][] = [];
    const note = (_: void, { id, idempotencyKey }: Scope) => void seen.push([id, idempotencyKey]);
    const inner = flow('inner', (_, { run }) => run(note));
    const byHand = (_: void, scope: Scope) => inner(undefined, scope);
    const { journal, names } = memoryJournal('order-7');
    await flow('outer', (_, { run }) => run(byHand))(undefined, { journal });
    expect(seen).toEqual([['order-7', 'order-7 > outer > byHand > inner > note']]);
    expect(names()).toEqual(['outer > byHand']);
  });
});
