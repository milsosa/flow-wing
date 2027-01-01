import { expect, expectTypeOf, it } from 'vitest';
import { asResult, createFlow, each, flow, named, withUndo } from '../src/index.ts';
import type { FlowScope, Hooks, Plugin, Scope } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

it('calls a step by its given name, also inside and around other wrappers, and its undo too', async () => {
  const names: string[] = [];
  const hooks: Hooks = { onStart: ({ path }) => names.push(path.join(' > ')) };
  const a = () => {};
  const inner = flow('inner', () => {});
  const f = flow('f', async (_, { run }) => {
    await run(withUndo(named('reserve', a), a));
    await run(named('charge', withUndo(a, a)));
    await run(asResult(named('notify', a)));
    await run(named('prepare', inner));
    await run(named('sendAll', each(named('send', a))), [undefined]);
    boom();
  });
  await failure(f(undefined, { hooks }));
  expect(names).toEqual([
    'f',
    'f > reserve',
    'f > charge',
    'f > notify',
    'f > prepare',
    'f > sendAll',
    'f > sendAll > [0]',
    'f > undo charge',
    'f > undo reserve',
  ]);
});

it('keeps the types, the context and the options of the step, and works when it is called by hand', async () => {
  const add = named('add', async (n: number, { context }: Scope<number>) => n + context);
  const f = flow('f', async (n: number, { run }: FlowScope<number>) => run(add, n));
  expectTypeOf(f).returns.toEqualTypeOf<Promise<number>>();
  expect(await f(1, { context: 2 })).toBe(3);
  expect(add.name).toBe('add');

  const seen: unknown[] = [];
  const note: Plugin<string> = { run: (value, step) => (seen.push(value, step.name), step.execute()) };
  const appFlow = createFlow({ plugins: { note } });
  const inner = appFlow('inner', () => 1, { note: 'kept' });
  expect(await appFlow('g', (_, { run }) => run(named('other', inner)))()).toBe(1);
  expect(seen).toEqual(['kept', 'other']);

  const byHand = flow('byHand', (_, scope: FlowScope<number>) => add(1, scope));
  expect(await byHand(undefined, { context: 2 })).toBe(3);
  const fail = named('fail', boom);
  const failsByHand = flow('byHand', (_, scope) => fail(undefined, scope));
  expect((await failure(failsByHand())).message).toBe('byHand > fail: boom');
});
