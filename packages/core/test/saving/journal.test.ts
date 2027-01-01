import { afterEach, describe, expect, it, vi } from 'vitest';
import { asResult, createFlow, each, flow, logTo, named, withUndo } from '../../src/index.ts';
import type { Flow, FlowError, Hooks, Journal, JournalStep, Plugin, Scope, StepOptions } from '../../src/index.ts';
import { boom, failure, sleep } from '../helpers.ts';

/** Keeps what it records as text, as a platform does. */
const memoryJournal = () => {
  const records = new Map<string, string>();
  const steps: JournalStep[] = [];
  const journal: Journal = {
    async record(step, work) {
      steps.push(step);
      if (!records.has(step.name)) records.set(step.name, JSON.stringify(await work()));
      return JSON.parse(records.get(step.name)!);
    },
  };
  return { journal, records, steps, names: () => [...records.keys()] };
};
/** Remembers nothing. */
const forgetful: Journal = { record: (_, work) => work() };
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
      const again: Journal = { record: (step, work) => sleep(ms).then(() => journal.record(step, work)) };
      expect(await f(undefined, { journal: ms ? again : journal })).toBe('won');
      expect(undo).not.toHaveBeenCalled();
      expect([...records.keys()]).toEqual(['f > charge', 'f > charge #2', 'f > winner', 'f > slow']);
    });

    it('fails the flow when it was saved meanwhile and can not be undone', async () => {
      const slowToSave: Journal = {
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
      const saving: Journal = { record: (_, work) => work().then((record) => sleep(20).then(() => record)) };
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

  it('takes the record of another process that was first, also when that one failed', async () => {
    const other: Journal = {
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
    const pay = flow('pay', async (name: string, { run }) =>
      run(async (loaded: string) => loaded, await run(load, name)),
    );
    const slowly = each(load, { concurrency: 1 });
    const f = flow('f', (_, { run }) =>
      Promise.all([run(pay, 'A'), run(pay, 'B'), run(slowly, ['A', 'A']), run(slowly, ['B', 'B'])]),
    );
    const expected = ['A', 'B', ['A', 'A'], ['B', 'B']];
    for (let i = 0; i < 2; i++) expect(await f(undefined, { journal })).toEqual(expected);
  });

  it('names an undo by its step, so that each runs once however the steps ended', async () => {
    const { journal } = memoryJournal();
    const refunds: string[] = [];
    let alive = true;
    const crashing: Journal = {
      async record(step, work) {
        if (!alive) return new Promise(() => {});
        const record = await journal.record(step, work);
        alive = refunds.length !== 1; // the process stops after the first refund
        return alive ? record : new Promise(() => {});
      },
    };
    const pay = withUndo(
      async (name: string) => (await sleep(name === 'A' ? 20 : 0), name),
      (name) => void refunds.push(name),
    );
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
    const hooks: Hooks = { onStart: ({ name }) => calls.push(`start ${name}`) };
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
    const f = flow('f', (_, { run }) => run(() => Promise.reject('sold out'), undefined));
    for (let i = 0; i < 2; i++) expect((await failure(f(undefined, { journal }))).message).toBe('f > step: sold out');
    expect(records.get('f > step')).toBe('{"ok":false,"error":{"name":"Error","message":"sold out"}}');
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
    const journal: Journal = { record: async (_, work) => (await work(), work()) };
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

  describe('when it fails', () => {
    /** Can't save or give back anything for the step with this name, until it is repaired. */
    const failingFor = (broken: string, when: 'before' | 'after' = 'after') => {
      const memory = memoryJournal();
      let isBroken = true;
      const journal: Journal = {
        async record(step, work) {
          if (!isBroken || step.name !== broken) return memory.journal.record(step, work);
          if (when === 'after') await work();
          throw new Error(`no space for ${step.name}`);
        },
      };
      return { ...memory, journal, repair: () => (isBroken = false) };
    };

    it.each(['before', 'after'] as const)('undoes nothing, and the run can carry on: %s the work', async (when) => {
      const refund = vi.fn();
      const pay = vi.fn(charge);
      const ship = vi.fn(() => 'shipped');
      const f = flow('f', async (_, { run }) => {
        await run(withUndo(named('pay', pay), refund), 1);
        return run(withUndo(named('ship', ship), refund));
      });
      for (const broken of ['f > pay', 'f > ship']) {
        pay.mockClear();
        const { journal, repair } = failingFor(broken, when);
        const error = await failure(f(undefined, { journal }));
        expect(error.message).toBe(`${broken}: no space for ${broken}`);
        repair();
        expect(await f(undefined, { journal })).toBe('shipped');
        expect(pay).toHaveBeenCalledTimes(broken === 'f > pay' && when === 'after' ? 2 : 1);
      }
      expect(refund).not.toHaveBeenCalled();
    });

    it('stops the undos that are left, and they run when the run starts again', async () => {
      const undone: string[] = [];
      const step = (name: string) =>
        withUndo(
          named(name, () => name),
          () => void undone.push(name),
        );
      const inner = flow('inner', (_, { run }) => run(step('b')));
      const f = flow('f', async (_, { run }) => {
        await run(step('a'));
        await run(inner);
        await run(boom);
      });
      const { journal, repair } = failingFor('f > inner > undo b', 'before');
      const { message } = await failure(f(undefined, { journal }));
      expect(message).toBe('f > inner > undo b: no space for f > inner > undo b');
      expect(undone).toEqual([]);
      repair();
      expect((await failure(f(undefined, { journal }))).message).toBe(`f > ${boom.name}: boom`);
      expect(undone).toEqual(['b', 'a']);
    });

    it('saves nothing of the steps that it cut short, so that they run again', async () => {
      const slow = vi.fn(() => sleep(20).then(() => 'slow'));
      const both = flow('both', (_, { run }) => Promise.all([run(named('slow', slow)), run(charge, 1)]));
      const leaving = flow('both', async (_, { run }) => {
        const slowOne = run(named('slow', slow));
        const paid = await run(charge, 1).catch(() => undefined);
        return paid && [await slowOne, paid]; // after the failure it leaves without waiting
      });
      for (const start of [both, leaving]) {
        slow.mockClear();
        const { journal, repair, names } = failingFor('both > charge');
        await failure(start(undefined, { journal }));
        await sleep(30);
        expect(names()).toEqual([]);
        repair();
        expect(await start(undefined, { journal })).toEqual(['slow', 'paid 1']);
        expect(slow).toHaveBeenCalledTimes(2);
      }
    });

    it('stops the flows beside it too: none tries again, and no failure counts as handled', async () => {
      const onRetry = vi.fn();
      const ends: unknown[] = [];
      const beside = flow('beside', async (_, { run }) => {
        await sleep(5);
        await run(charge, 1);
      });
      const f = flow('f', (_, { run }) =>
        Promise.all([run(charge, 1), run(asResult(beside), undefined, { retry: { attempts: 3, delay: 0 } })]),
      );
      const onEnd: Hooks['onEnd'] = ({ name }, result) => ends.push([name, result.ok || result.handled]);
      await failure(f(undefined, { journal: failingFor('f > charge').journal, hooks: { onRetry, onEnd } }));
      expect(onRetry).not.toHaveBeenCalled();
      expect(ends).toEqual([
        ['charge', true],
        ['beside', false],
        ['f', false],
      ]);
    });

    it('ends at once, also when another step only ends when it is cancelled', async () => {
      const waits = (_: void, { signal }: Scope) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      const f = flow('f', (_, { run }) => Promise.all([run(waits), run(charge, 1)]));
      const { message } = await failure(f(undefined, { journal: failingFor('f > charge').journal }));
      expect(message).toBe('f > charge: no space for f > charge');
    });

    it('starts no undo that is a flow', async () => {
      const undo = vi.fn();
      const f = flow('f', async (_, { run }) => {
        await run(withUndo(charge, flow('undo', undo)), 1);
        await run(boom);
      });
      await failure(f(undefined, { journal: failingFor('f > boom').journal }));
      expect(undo).not.toHaveBeenCalled();
    });

    it('tells the hooks that the run failed, and was not cancelled', async () => {
      const onFail = vi.fn();
      const ends: [string, boolean][] = [];
      const lines: string[] = [];
      const log = (line: string) => void lines.push(line);
      const watching: Hooks = {
        onFail: ({ name }, { message }) => onFail(name, message),
        onEnd: ({ name }, { ok }) => ends.push([name, ok]),
      };
      const f = flow('f', (_, { run }) =>
        Promise.race([run(named('fast', () => 1)), run(named('slow', () => sleep(20)))]),
      );
      const hooks = [watching, logTo({ info: log, error: log })];
      await failure(f(undefined, { journal: failingFor('f > slow').journal, hooks }));
      expect(onFail.mock.calls).toEqual([['f', 'f > slow: no space for f > slow']]);
      expect(ends.at(-1)).toEqual(['f', false]);
      expect(lines.at(-1)).toContain('no space');
    });

    it('fails the run, whatever the flow makes of it, and starts no other step or try', async () => {
      const next = vi.fn();
      const starts: string[] = [];
      const hooks: Hooks = { onStart: ({ name }) => starts.push(name) };
      const inner = flow('inner', async (_, { run }) => {
        await run(charge, 1);
      });
      const f = flow('f', async (_, { run }) => {
        await run(asResult(inner), undefined, { retry: { attempts: 3, delay: 0 } }).catch(() => {});
        await run(next, undefined).catch(() => {});
        await run(flow('other', next)).catch(() => {});
        return 'done';
      });
      const { journal } = failingFor('f > inner > charge');
      const retries = vi.fn();
      const { message } = await failure(f(undefined, { journal, hooks: { ...hooks, onRetry: retries } }));
      expect(message).toBe('f > inner > charge: no space for f > inner > charge');
      expect(next).not.toHaveBeenCalled();
      expect(retries).not.toHaveBeenCalled();
      expect(starts).toEqual(['f', 'inner', 'charge']);
    });
  });
});

it('the id of the run reaches steps, hooks and flows inside', async () => {
  const ids: unknown[] = [];
  const hooks: Hooks = { onStart: ({ id }) => ids.push(id) };
  const step = (_: void, { id }: { id?: string | undefined }) => ids.push(id);
  const inner = flow('inner', (_, { run }) => run(step));
  const f = flow('f', (_, { run }) => run(inner));
  await f(undefined, { id: 'order-1', hooks });
  expect(ids).toEqual(Array(4).fill('order-1'));
});
