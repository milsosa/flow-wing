import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createFlow, flow, withUndo } from '../src/index.ts';
import type { Flow, FlowScope, Scope } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

const double = async (n: number) => n * 2;
const now = () => 7;

describe('flow', () => {
  it('is an async function that calls its steps, and infers the types', async () => {
    const f = flow('label', async (n: number, { run }) => {
      const doubled = await run(double, n);
      return { label: `${doubled}` };
    });
    expectTypeOf(f).toEqualTypeOf<Flow<number, { label: string }, unknown, undefined>>();
    expect(f.name).toBe('label');
    expect(await f(2)).toEqual({ label: '4' });
  });

  it('starts at once, unless ten others are starting around it, because that would fill the stack', async () => {
    const started: number[] = [];
    const visit: Flow<number, void> = flow('visit', async (level: number, { run }) => {
      started.push(level);
      if (level < 12) await run(visit, level + 1);
    });
    const firstTen = Array.from({ length: 10 }, (_, i) => i + 1);
    const runs = [visit(1), visit(1)];
    expect(started).toEqual([...firstTen, ...firstTen]);
    await Promise.all(runs);
    expect(started.slice(20).sort()).toEqual([11, 11, 12, 12]);
  });

  it('starts at once, however many others are running side by side, in a flow or not', async () => {
    let started = 0;
    const serve = flow('serve', (_, { run }) => run(() => (started++, sleep(1))));
    const serveAll = flow('serveAll', (_, { run }) => Promise.all(Array.from({ length: 1000 }, () => run(serve))));
    const requests = [serveAll(), ...Array.from({ length: 1000 }, () => serve())];
    expect(started).toBe(2000);
    await Promise.all(requests);
  });

  it('needs no input if its function takes none, and neither do its steps', async () => {
    const load = flow('load', async (_, { run }) => (await run(now)) + 1);
    expectTypeOf(load).toEqualTypeOf<Flow<void, number, unknown, undefined>>();
    const outer = flow('outer', (_, { run }) => run(load));
    expect([await load(), await load(undefined, { signal: AbortSignal.timeout(1000) }), await outer()]).toEqual([
      8, 8, 8,
    ]);
  });

  it('has the `meta` that it was given, with its own type, so that an adapter can ask for what it needs', async () => {
    const meta = { description: 'Refunds an order', destructive: true, scopes: ['refunds'] };
    const refund = flow('refund', (id: string) => id, { meta, timeout: 1000 });
    expect(refund.meta).toBe(meta);
    expect(await refund('a1')).toBe('a1');
    expect(createFlow({ timeout: 1000 })('f', () => {}, { meta: 'x' }).meta).toBe('x');
    expect(flow('f', () => {}).meta).toBeUndefined();

    const describe = <In, Out>(f: Flow<In, Out, unknown, { description: string }>) => f.meta.description;
    expect(describe(refund)).toBe('Refunds an order');
    // @ts-expect-error this flow has no description
    expect(() => describe(flow('f', () => {}))).toThrow(TypeError);
    // @ts-expect-error every flow already has this option
    createFlow({ plugins: { meta: {} } });
    expectTypeOf(refund).toExtend<Flow<string, string>>();
  });

  it('can be a step of another flow, and is named in the path', async () => {
    const inner = flow('inner', (_: number, { run }) => run(boom));
    const outer = flow('outer', (n: number, { run }) => run(inner, n));
    expect((await failure(outer(1))).path).toEqual(['outer', 'inner', 'boom']);
  });

  it('calls a step without a name "step"', async () => {
    expect((await failure(flow('f', (_, { run }) => run(() => boom()))())).path).toEqual(['f', 'step']);
    const byHand = withUndo(
      () => boom(),
      () => {},
    );
    expect((await failure(flow('f', (_, scope) => byHand(undefined, scope))())).path).toEqual(['f', 'step']);
  });

  it('names itself for an error in its own code', async () => {
    expect((await failure(flow('f', boom)())).message).toBe('f: boom');
  });

  it('takes ordinary code: conditions, loops and try', async () => {
    const f = flow('f', async (numbers: number[], { run }) => {
      let total = 0;
      for (const n of numbers) if (n > 1) total += await run(double, n);
      try {
        await run(boom);
      } catch {
        return total;
      }
      return 0;
    });
    expect(await f([1, 2, 3])).toBe(10);
  });

  it('shares one context with nested flows, and keeps concurrent runs apart', async () => {
    type Context = { log: string[] };
    const note = (text: string, { context }: Scope<Context>) => context.log.push(text);
    const inner = flow('inner', async (n: number, { run }: FlowScope<Context>) => {
      await run(sleep, 1);
      await run(note, `inner ${n}`);
    });
    const outer = flow('outer', (n: number, { run }: FlowScope<Context>) => run(inner, n));
    const a: Context = { log: [] };
    const b: Context = { log: [] };
    await Promise.all([outer(1, { context: a }), outer(2, { context: b })]);
    expect([a.log, b.log]).toEqual([['inner 1'], ['inner 2']]);
  });

  it('runs thousands of steps', async () => {
    const f = flow('f', async (_, { run }) => {
      let n = 0;
      for (let i = 0; i < 20_000; i++) n = await run((m: number) => m + 1, n);
      return n;
    });
    expect(await f()).toBe(20_000);
  });

  it('starts below the path that it is given, for a run that another step starts by hand', async () => {
    const seen: string[] = [];
    const hooks = { onStart: ({ path }: { path: readonly string[] }) => seen.push(path.join(' > ')) };
    const inner = flow('inner', (_, { run }) => run(now));
    await flow('outer', (_, { path }) => inner(undefined, { path, hooks }))();
    expect(seen).toEqual(['outer > inner', 'outer > inner > now']);
  });

  // Checked by `pnpm typecheck`, not at run time: each `@ts-expect-error` fails the
  // typecheck if the line below it compiles. `check` is never called, only compiled.
  it('checks types of inputs and context', () => {
    const load = (id: string, { context }: Scope<{ db: Map<string, number> }>) => context.db.get(id);
    const typed = flow('typed', (id: string, { run }: FlowScope<{ db: Map<string, number> }>) => run(load, id));
    const db = new Map<string, number>();
    const check = () => {
      // @ts-expect-error the context is missing
      void typed('a');
      // @ts-expect-error `db` must be a map
      void typed('a', { context: { db: 1 } });
      // @ts-expect-error the input must be a string
      void typed(1, { context: { db } });
      // @ts-expect-error the step takes a string
      flow('f', (n: number, { run }) => run(parseInt as (text: string) => number, n));
      // @ts-expect-error the step needs an input
      flow('f', (_, { run }) => run(double));
      // @ts-expect-error this flow declares no context, so it has no `db` to give the step
      flow('f', (id: string, { run }) => run(load, id));
      // @ts-expect-error the same for a flow as a step
      flow('f', (id: string, { run }) => run(typed, id));
      const asksForRun = (_: void, { run }: FlowScope) => run(now);
      // @ts-expect-error only a flow gets `run`
      flow('f', (_, { run }) => run(asksForRun));
      // These must compile: an input that a step can do without can be left out.
      const list = (limit = 10) => limit;
      flow('f', (_, { run }) => run(list));
      // This one must compile: a flow may have more context than its steps need.
      flow('f', (id: string, { run }: FlowScope<{ db: typeof db; more: string }>) => run(typed, id));
      // @ts-expect-error a journal needs the id of its run
      void typed('a', { context: { db }, journal: { record: (_, work) => work() } });
      // This one must compile: a journal with an id needs no `id` option.
      void typed('a', { context: { db }, journal: { id: 'run-1', record: (_, work) => work() } });
      const plain = flow('plain', () => 1);
      // @ts-expect-error a journal needs the id of its run
      void plain(undefined, { journal: { record: (_, work) => work() } });
      void plain(undefined, { journal: { id: 'run-1', record: (_, work) => work() } });
    };
    expect(check).toBeTypeOf('function');
  });
});

describe('Promise.all in a flow', () => {
  it('cancels the others when one fails, and undoes what had finished', async () => {
    const log: string[] = [];
    const aborted = vi.fn();
    const hang = (_: void, { signal }: Scope) => new Promise(() => signal.addEventListener('abort', aborted));
    const hold = withUndo(
      () => log.push('hold'),
      () => log.push('release'),
    );
    const late = () => sleep(10).then(boom);
    const f = flow('f', (_, { run }) => Promise.all([run(hold), run(hang), run(late)]));
    expect((await failure(f())).path).toEqual(['f', 'late']);
    expect(log).toEqual(['hold', 'release']);
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('cancels a step that the flow did not wait for', async () => {
    const aborted = vi.fn();
    const hang = (_: void, { signal }: Scope) => new Promise(() => signal.addEventListener('abort', aborted));
    const f = flow('f', async (_, { run }) => {
      void run(hang);
      return 'done';
    });
    expect(await f()).toBe('done');
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('does not wait for anything at its end, without a journal', async () => {
    const order: string[] = [];
    const timer = sleep(0).then(() => order.push('timer'));
    await flow('f', (_, { run }) => Promise.all([run(() => 1), run(() => 2)]))();
    order.push('flow');
    await timer;
    expect(order).toEqual(['flow', 'timer']);
  });
});
