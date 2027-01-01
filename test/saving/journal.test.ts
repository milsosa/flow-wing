import { describe, expect, it, vi } from 'vitest';
import { asResult, createFlow, each, flow, withUndo } from '../../src/index.ts';
import type { Hooks, Journal, JournalStep, Plugin, Scope } from '../../src/index.ts';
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
    const f = createFlow({ plugins: { note }, hooks })('f', (_, { run }) => run(step, undefined, { note: true }));
    await f(undefined, { journal });
    expect(calls.splice(0)).toEqual(['start f', 'plugin', 'start step', 'step']);
    expect(await f(undefined, { journal })).toBe(4);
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

  it('fails the run with the path of the step if the journal fails', async () => {
    const refund = vi.fn();
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(charge, refund), 1);
      await run(function ship() {});
    });
    for (const broken of ['f > charge', 'f > ship', 'f > undo charge']) {
      const journal: Journal = {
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
  const hooks: Hooks = { onStart: ({ id }) => ids.push(id) };
  const step = (_: void, { id }: { id?: string | undefined }) => ids.push(id);
  const inner = flow('inner', (_, { run }) => run(step));
  const f = flow('f', (_, { run }) => run(inner));
  await f(undefined, { id: 'order-1', hooks });
  expect(ids).toEqual(Array(4).fill('order-1'));
});
