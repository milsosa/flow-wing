import { expect, it } from 'vitest';
import { asResult, createFlow, each, flow, logTo, withUndo } from '../src/index.ts';
import type { Plugin } from '../src/index.ts';

/** Runs a flow and returns what it logged, without the times. */
async function logLinesOf(run: (hooks: ReturnType<typeof logTo>) => Promise<unknown>) {
  const lines: string[] = [];
  const log = (level: string) => (message: string) => void lines.push(`${level} ${message.replace(/ \(\d+ ms\)/, '')}`);
  await run(logTo({ info: log('info'), error: log('error') })).catch(() => {});
  return lines;
}
const soldOut = () => {
  throw new Error('sold out');
};

it('logs a failure once as an error, and then the undos', async () => {
  const reserve = withUndo(
    function reserve() {},
    () => {},
  );
  const order = flow('order', async (_, { run }) => {
    await run(reserve);
    await run(soldOut);
  });
  expect(await logLinesOf((hooks) => order(undefined, { hooks }))).toEqual([
    'info ok        order > reserve',
    'error failed    order > soldOut: sold out',
    'info ok        order > undo reserve',
    'info failed    order',
  ]);
});

it('logs a failure once, also when a step throws something else than an error and an undo fails', async () => {
  const reserve = withUndo(
    function reserve() {},
    () => Promise.reject(new Error('no connection')),
  );
  const refuse = () => Promise.reject('sold out');
  const order = flow('order', async (_, { run }) => {
    await run(reserve);
    await run(refuse);
  });
  const f = flow('f', (_, { run }) => run(order));
  expect(await logLinesOf((hooks) => f(undefined, { hooks }))).toEqual([
    'info ok        f > order > reserve',
    'error failed    f > order > refuse: sold out',
    'error failed    f > order > undo reserve: no connection',
    'info failed    f > order',
    'info failed    f',
  ]);
});

it('says which failures were handled', async () => {
  const f = flow('f', (list: number[], { run }) => run(each(asResult((n: number) => (n === 2 ? soldOut() : n))), list));
  expect(await logLinesOf((hooks) => f([1, 2], { hooks }))).toEqual([
    'info ok        f > each > [0]',
    'info handled   f > each > [1]: sold out',
    'info ok        f > each',
    'info ok        f',
  ]);
});

it('blames only the step that failed, also when the flow returns its result', async () => {
  const load = flow('load', (_, { run }) => run(soldOut));
  const f = flow('f', (_, { run }) => run(asResult(load)));
  expect(await logLinesOf((hooks) => f(undefined, { hooks }))).toEqual([
    'error failed    f > load > soldOut: sold out',
    'info handled   f > load: sold out',
    'info ok        f',
  ]);
});

it('says why a step could not run, though its hooks are never told about it', async () => {
  const locked: Plugin<true> = { run: () => Promise.reject(new Error('redis is down')) };
  const inner = createFlow({ plugins: { locked } })('inner', (_, { run }) =>
    run(() => {}, undefined, { locked: true }),
  );
  const f = flow('f', (_, { run }) => run(flow('inner', (_, scope) => inner(undefined, scope))));
  const reason = 'f > inner > inner > step: redis is down';
  expect(await logLinesOf((hooks) => f(undefined, { hooks }))).toEqual([
    `error failed    f > inner > inner: ${reason}`,
    'info failed    f > inner',
    'info failed    f',
  ]);
});

it('tells a cancelled step from a failed one', async () => {
  const stop = new AbortController();
  const wait = () => {
    stop.abort(new Error('left'));
    return new Promise(() => {});
  };
  const f = flow('f', (_, { run }) => run(wait));
  expect(await logLinesOf((hooks) => f(undefined, { hooks, signal: stop.signal }))).toEqual([
    'info cancelled f > wait',
    'info cancelled f',
  ]);
});
