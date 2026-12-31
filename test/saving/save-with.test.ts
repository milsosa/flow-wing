import { describe, expect, it, vi } from 'vitest';
import { asResult, createFlow, each, flow, withUndo } from '../../src/index.ts';
import type { Hooks, Plugin, SaveWith, Scope } from '../../src/index.ts';
import { boom, failure, sleep } from '../helpers.ts';

/** Saves outputs and errors by name, as a platform does. */
const memoryStore = () => {
  const saved = new Map<string, () => unknown>();
  const saveWith: SaveWith = async (name, work) => {
    if (!saved.has(name)) {
      const answer = await work().then(
        (value) => () => value,
        (error: Error) => () => {
          throw new Error(error.message);
        },
      );
      saved.set(name, answer);
    }
    return saved.get(name)!();
  };
  return { saveWith, names: () => [...saved.keys()] };
};
const charge = (n: number) => `paid ${n}`;

describe('saveWith', () => {
  it('saves each function called with run once, with all its tries, and undos, but no flow', async () => {
    const { saveWith, names } = memoryStore();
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
    await failure(f(undefined, { saveWith }));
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
    const { saveWith, names } = memoryStore();
    const f = flow('f', async (_, { run }) => {
      let last = '';
      for (let i = 1; i <= 3; i++) last = await run(charge, i);
      return last;
    });
    for (let i = 0; i < 2; i++) expect(await f(undefined, { saveWith })).toBe('paid 3');
    expect(names()).toEqual(['f > charge', 'f > charge #2', 'f > charge #3']);
  });

  it('names a step by who calls it, so that outputs stay apart however fast the steps are', async () => {
    const { saveWith } = memoryStore();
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
    for (let i = 0; i < 2; i++) expect(await f(undefined, { saveWith })).toEqual(expected);
  });

  it('names an undo by its step, so that each runs once however the steps ended', async () => {
    const { saveWith } = memoryStore();
    const refunds: string[] = [];
    let alive = true;
    const crashing: SaveWith = async (name, work) => {
      if (!alive) return new Promise(() => {});
      const output = await saveWith(name, work);
      alive = refunds.length !== 1; // the process stops after the first refund
      return alive ? output : new Promise(() => {});
    };
    const pay = withUndo(
      async (name: string) => (await sleep(name === 'A' ? 20 : 0), name),
      (name) => void refunds.push(name),
    );
    const f = flow('f', async (_, { run }) => {
      await Promise.all([run(pay, 'A'), run(pay, 'B')]);
      await run(boom);
    });
    void f(undefined, { saveWith: crashing });
    await vi.waitUntil(() => !alive);
    await failure(f(undefined, { saveWith }));
    expect(refunds.sort()).toEqual(['A', 'B']);
  });

  it('saves an undo once, with all its tries', async () => {
    const { saveWith, names } = memoryStore();
    const refund = vi
      .fn(boom)
      .mockImplementationOnce(boom)
      .mockImplementation(() => undefined as never);
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(charge, refund, { retry: { attempts: 2, delay: 0 } }), 1);
      boom();
    });
    await failure(f(undefined, { saveWith }));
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
    const saved = await failure(f(undefined, { saveWith: (_, work) => work() }));
    expect([saved.message, saved.undoErrors.length]).toEqual([plain.message, 1]);
    const deeper = flow('g', (_, { run }) =>
      run(function byHand(_: void, scope: Scope) {
        return flow('inner', (__, { run }) => run(boom))(undefined, scope);
      }),
    );
    expect((await failure(deeper(undefined, { saveWith: (_, work) => work() }))).message).toBe(
      `g > byHand > inner > ${boom.name}: boom`,
    );
  });

  it('keeps a failed undo of a step that another one calls directly', async () => {
    const pay = async (amount: number, scope: Scope) => {
      await withUndo(charge, boom)(amount, scope);
      throw new Error('no receipt');
    };
    const error = await failure(flow('f', (_, { run }) => run(pay, 5))(undefined, { saveWith: (_, work) => work() }));
    expect(error.undoErrors).toHaveLength(1);
  });

  it('uses what was saved, without calling the step, its plugins or its hooks', async () => {
    const { saveWith } = memoryStore();
    const calls: string[] = [];
    const note: Plugin<true> = { run: (_, step) => (calls.push('plugin'), step.execute()) };
    const hooks: Hooks = { onStart: ({ name }) => calls.push(`start ${name}`) };
    const step = () => calls.push('step');
    const f = createFlow({ plugins: { note }, hooks })('f', (_, { run }) => run(step, undefined, { note: true }));
    await f(undefined, { saveWith });
    expect(calls.splice(0)).toEqual(['start f', 'plugin', 'start step', 'step']);
    expect(await f(undefined, { saveWith })).toBe(4);
    expect(calls).toEqual(['start f']);
  });

  it('gets the error of the step itself, and a saved one fails the step again, with its path', async () => {
    const { saveWith } = memoryStore();
    const original = new RangeError('declined');
    const thrown = vi.fn();
    const watch: SaveWith = (name, work) =>
      saveWith(name, () => work().catch((error: unknown) => (thrown(error), Promise.reject(error))));
    const pay = vi.fn(() => Promise.reject(original));
    const f = flow('f', (_, { run }) => run(pay));
    for (let i = 0; i < 2; i++) {
      const error = await failure(f(undefined, { saveWith: watch }));
      expect(error.message).toBe(`f > ${pay.name}: declined`);
    }
    expect(thrown).toHaveBeenCalledExactlyOnceWith(original);
    expect(pay).toHaveBeenCalledOnce();
  });

  it('fails the run with the path of the step if saving fails', async () => {
    const refund = vi.fn();
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(charge, refund), 1);
      await run(function ship() {});
    });
    for (const broken of ['f > charge', 'f > ship', 'f > undo charge']) {
      const saveWith: SaveWith = async (name, work) => {
        const output = await work();
        if (name === broken || (broken === 'f > undo charge' && name === 'f > ship'))
          throw new Error(`no space for ${name}`);
        return output;
      };
      const { message } = await failure(f(undefined, { saveWith }));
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
