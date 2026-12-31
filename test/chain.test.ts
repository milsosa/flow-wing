import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { flow } from '../src/index.ts';
import type { Chain } from '../src/index.ts';
import { sleep } from './helpers.ts';

describe('a chain of steps', () => {
  it('passes each output to the next step, sync or async, and infers the types', async () => {
    const f = flow<string>('length')
      .pipe((s) => s.trim())
      .pipe(async (s) => s.length)
      .pipe((n) => ({ n }));
    expectTypeOf(f).toEqualTypeOf<Chain<string, { n: number }>>();
    expect(await f('  abc ')).toEqual({ n: 3 });
  });

  it('returns its input when empty and needs no input by default', async () => {
    expect(await flow<number>()(1)).toBe(1);
    expect(await flow().pipe(() => 2)()).toBe(2);
  });

  it('accepts steps that return nothing', async () => {
    const f = flow<number>().pipe(() => {});
    expectTypeOf(f).returns.resolves.toEqualTypeOf<void>();
    expect(await f(1)).toBeUndefined();
  });

  it('does not change a flow when piping from it', async () => {
    const base = flow<number>().pipe((n) => n + 1);
    const double = base.pipe((n) => n * 2);
    const text = base.pipe((n) => `${n}`);
    expect([await base(1), await double(1), await text(1)]).toEqual([2, 4, '2']);
  });

  it('shares one context with nested flows, and keeps concurrent runs apart', async () => {
    type Context = { log: string[] };
    const inner = flow<number, Context>('inner').pipe((n, { context }) => {
      context.log.push(`inner ${n}`);
      return n;
    });
    const outer = flow<number, Context>('outer')
      .pipe(() => sleep(1))
      .pipe(() => 5)
      .pipe(inner);
    const a: Context = { log: [] };
    const b: Context = { log: [] };
    await Promise.all([outer(1, { context: a }), outer(1, { context: b })]);
    expect([a.log, b.log]).toEqual([['inner 5'], ['inner 5']]);
  });

  // Checked by `npm run typecheck`, not at run time: each `@ts-expect-error` fails the
  // typecheck if the line below it compiles. `check` is never called, only compiled.
  it('checks types of inputs and context', () => {
    const typed = flow<string, { id: number }>().pipe((s) => s.length);
    const check = () => {
      // @ts-expect-error the context is missing
      void typed('a');
      // @ts-expect-error `id` must be a number
      void typed('a', { context: { id: 'x' } });
      // @ts-expect-error the input must be a string
      void typed(1, { context: { id: 1 } });
      // @ts-expect-error the flow outputs a number, but this step takes a string
      typed.pipe((s: string) => s);
      // @ts-expect-error the outer flow has no `id` to give the nested one
      flow<string>().pipe(typed);
      // This one must compile: the outer flow may have more context than the nested one needs.
      flow<string, { id: number; more: string }>().pipe(typed);
    };
    expect(check).toBeTypeOf('function');
  });

  it('runs a flow with thousands of steps', async () => {
    let f = flow<number>();
    for (let i = 0; i < 20_000; i++) f = f.pipe((n) => n + 1);
    expect(await f(0)).toBe(20_000);
  });

  it('hands a query builder to the first step without running the query', async () => {
    const run = vi.fn((resolve: (rows: string[]) => void) => resolve(['ana']));
    const query = { limit: vi.fn(() => query), then: run };
    const f = flow<typeof query>().pipe((given) => {
      expect(run).not.toHaveBeenCalled();
      return given.limit();
    });
    expect(await f(query)).toEqual(['ana']);
    expect(run).toHaveBeenCalledOnce();
  });
});
