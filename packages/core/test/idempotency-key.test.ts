import { describe, expect, it } from 'vitest';
import { each, flow, withUndo } from '../src/index.ts';
import type { Journal, Scope } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

/** A step that writes down the key that it gets. */
const setUp = () => {
  const keys: string[] = [];
  const pay = (_: unknown, { idempotencyKey }: Scope) => void keys.push(idempotencyKey);
  return { keys, pay };
};

describe('idempotencyKey', () => {
  it('is different for each call, also in a loop, in each, and for undos', async () => {
    const { keys, pay } = setUp();
    const refund = (_: unknown, { idempotencyKey }: Scope) => void keys.push(idempotencyKey);
    const inner = flow('inner', (_, { run }) => run(pay, 1));
    const f = flow('f', async (_, { run }) => {
      await run(withUndo(pay, refund), 1);
      await run(withUndo(pay, refund), 1);
      await run(each(pay), [1, 2]);
      await run(inner);
      await run(inner);
      boom();
    });
    await failure(f(undefined, { id: 'a' }));
    expect(keys).toEqual([
      'a > f > pay',
      'a > f > pay #2',
      'a > f > each > [0]',
      'a > f > each > [1]',
      'a > f > inner > pay',
      'a > f > inner #2 > pay',
      'a > f > undo pay #2',
      'a > f > undo pay',
    ]);
  });

  it('stays the same when a call is tried again, and when the run starts again with the same id', async () => {
    const { keys, pay } = setUp();
    const fails = (_: unknown, scope: Scope) => (pay(_, scope), boom());
    const f = flow('f', (_, { run }) => run(fails, undefined, { retry: { attempts: 2, delay: 0 } }));
    await failure(f(undefined, { id: 'a' }));
    await failure(f(undefined, { id: 'a' }));
    expect(keys).toEqual(Array(4).fill('a > f > fails'));
  });

  it('is different for each run without an id', async () => {
    const { keys, pay } = setUp();
    const ids: string[] = [];
    const f = flow('f', (_, { run }) => run(pay, undefined));
    const withId = flow('g', (_, { run }) => run((_: void, { id }) => void ids.push(id)));
    await f();
    await f();
    await withId();
    expect(new Set(keys).size).toBe(2);
    expect(keys[0]).toMatch(/^[\w-]{36} > f > pay$/);
    expect(ids[0]).toMatch(/^[\w-]{36}$/);
  });

  it('is different for each flow that a step runs by hand', async () => {
    const { keys, pay } = setUp();
    const inner = flow('inner', (_, { run }) => run(pay, undefined));
    const byHand = async (_: void, scope: Scope) => {
      await inner(undefined, scope);
      await inner(undefined, scope);
      await inner(undefined, { id: scope.id, path: scope.path });
    };
    await flow('f', (_, { run }) => run(byHand))(undefined, { id: 'a' });
    expect(keys).toEqual([
      'a > f > byHand > inner > pay',
      'a > f > byHand > inner #2 > pay',
      'a > f > byHand > inner > pay', // told only the path, so it can't know about the others
    ]);
  });

  it('is there too when a step that calls others is used without a flow', async () => {
    const { keys, pay } = setUp();
    const { signal } = new AbortController();
    await each(pay)([1], { id: 'a', idempotencyKey: 'mine', path: ['test'], signal, context: undefined });
    expect(keys).toEqual(['a > test > [0]']);
  });

  it('is told to hooks, and is the name in the journal with the id in front', async () => {
    const seen: string[] = [];
    const names: string[] = [];
    const journal: Journal = { id: 'a', record: ({ name }, work) => (names.push(name), work()) };
    const f = flow('f', async (_, { run }) => {
      await run(boom).catch(() => {});
      await run(boom).catch(() => {});
    });
    await f(undefined, { id: 'a', journal, hooks: { onStart: ({ idempotencyKey }) => seen.push(idempotencyKey) } });
    expect(seen).toEqual(['a > f', 'a > f > boom', 'a > f > boom #2']);
    expect(names.map((name) => `a > ${name}`)).toEqual(seen.slice(1));
  });
});
