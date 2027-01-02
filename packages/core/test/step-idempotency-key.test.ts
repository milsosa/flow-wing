import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { each, flow, withUndo } from '../src/index.ts';
import type { Journal, Scope, Undo, UndoScope } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

/** A charge and its refund, which write down the keys that they get. */
const setUp = () => {
  const charged: string[] = [];
  const refunded: string[] = [];
  const ownKeys: string[] = [];
  const charge = (_: unknown, { idempotencyKey }: Scope) => void charged.push(idempotencyKey);
  const refund = (_: unknown, { idempotencyKey, stepIdempotencyKey }: UndoScope) => {
    refunded.push(stepIdempotencyKey);
    ownKeys.push(idempotencyKey);
  };
  return { charged, refunded, ownKeys, charge, refund };
};

describe('stepIdempotencyKey, for an undo', () => {
  it('is the key of the call that it undoes, next to a key of its own', async () => {
    const { charged, refunded, ownKeys, charge, refund } = setUp();
    const pay = withUndo(charge, refund);
    const f = flow('f', async (_, { run }) => {
      await run(pay, 1);
      await run(pay, 1);
      boom();
    });
    await failure(f(undefined, { id: 'a' }));
    expect(charged).toEqual(['a > f > charge', 'a > f > charge #2']);
    expect(refunded).toEqual(['a > f > charge #2', 'a > f > charge']);
    expect(ownKeys).toEqual(['a > f > undo charge #2', 'a > f > undo charge']);
  });

  it('is there when the step failed in every try, and the same in every try of the undo', async () => {
    const { charged, refunded, charge, refund } = setUp();
    const fails = (_: unknown, scope: Scope) => (charge(_, scope), boom());
    const refundFails = (_: unknown, scope: UndoScope) => (refund(_, scope), boom());
    const retry = { attempts: 2, delay: 0 };
    const pay = withUndo(fails, refundFails, { retry });
    await failure(flow('f', (_, { run }) => run(pay, 1, { retry }))(undefined, { id: 'a' }));
    expect(charged).toEqual(['a > f > fails', 'a > f > fails']);
    expect(refunded).toEqual(charged);
  });

  it('is there when the step took too long', async () => {
    const { charged, refunded, charge, refund } = setUp();
    const slow = (_: unknown, scope: Scope) => (charge(_, scope), sleep(20));
    const pay = withUndo(slow, refund);
    await failure(flow('f', (_, { run }) => run(pay, 1, { timeout: 5 }))(undefined, { id: 'a' }));
    expect(refunded).toEqual(charged);
  });

  it('belongs to the item in each, and to the call of a flow inside', async () => {
    const { charged, refunded, charge, refund } = setUp();
    const inner = flow('inner', (_, { run }) => run(each(withUndo(charge, refund)), [1, 2]));
    const f = flow('f', async (_, { run }) => {
      await run(inner);
      await run(inner);
      boom();
    });
    await failure(f(undefined, { id: 'a' }));
    expect(new Set(charged).size).toBe(4);
    expect(refunded.toSorted()).toEqual(charged.toSorted());
  });

  it('is the key of the flow when a whole flow is undone', async () => {
    const { refunded, charge, refund } = setUp();
    const order = flow('order', (_, { run }) => run(charge, 1));
    await failure(flow('f', (_, { run }) => run(withUndo(order, refund)).then(boom))(undefined, { id: 'a' }));
    expect(refunded).toEqual(['a > f > order']);
  });

  it('is the same for two undos around one step', async () => {
    const { charged, refunded, charge, refund } = setUp();
    const fails = (_: unknown, scope: Scope) => (charge(_, scope), boom());
    const pay = withUndo(withUndo(fails, refund), refund);
    await failure(flow('f', (_, { run }) => run(pay, 1))(undefined, { id: 'a' }));
    expect(charged).toEqual(['a > f > fails']);
    expect(refunded).toEqual(['a > f > fails', 'a > f > fails']);
  });

  it('is the same after a crash, when the step comes back from the journal', async () => {
    const { charged, refunded, charge, refund } = setUp();
    const saved = new Map<string, unknown>();
    let alive = true;
    const journal: Journal = {
      id: 'a',
      async record({ name }, work) {
        if (!alive) return new Promise(() => {});
        if (!saved.has(name)) saved.set(name, await work());
        return saved.get(name);
      },
    };
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(charge, refund), 1);
      await run(boom);
    });
    const crash = () => {
      alive = false;
    };
    const stop = { when: ({ name }: { name: string }) => name === 'charge', onEnd: crash };
    void f(undefined, { journal, hooks: stop });
    await vi.waitUntil(() => saved.has('f > charge'));
    alive = true;
    await failure(f(undefined, { journal }));
    expect(charged).toEqual(['a > f > charge']);
    expect(refunded).toEqual(charged);
  });

  it('has a type, also for an undo that is written on its own', () => {
    const refund: Undo<number, string> = (_, { stepIdempotencyKey, output }) => {
      expectTypeOf(stepIdempotencyKey).toEqualTypeOf<string>();
      expectTypeOf(output).toEqualTypeOf<string | undefined>();
    };
    const release = (_: number, { context }: UndoScope<string, { db: string }>) => context.db;
    withUndo((n: number) => `charge ${n}`, refund);
    withUndo((n: number) => `reserve ${n}`, release);
    // @ts-expect-error A step undoes nothing.
    void ((_: number, { stepIdempotencyKey }: Scope) => stepIdempotencyKey);
  });
});
