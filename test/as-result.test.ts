import { describe, expect, it, vi } from 'vitest';
import { asResult, each, flow, withUndo } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

describe('asResult', () => {
  it('turns failures into values', async () => {
    const f = flow('f', (list: number[], { run }) => run(each(asResult((n: number) => (n === 2 ? boom() : n))), list));
    const [one, two] = await f([1, 2]);
    expect(one).toEqual({ ok: true, value: 1 });
    expect(two).toMatchObject({ ok: false, error: { path: ['f', 'each', '[1]'] } });
  });

  it('does not hide a cancelled run', async () => {
    const controller = new AbortController();
    const after = vi.fn();
    const f = flow('f', async (_, { run }) => {
      await run(asResult(() => controller.abort(new Error('stop')) ?? boom()));
      after();
    });
    expect((await failure(f(undefined, { signal: controller.signal }))).cause).toMatchObject({ message: 'stop' });
    expect(after).not.toHaveBeenCalled();
  });

  it('keeps the failed undos of an error that is thrown again', async () => {
    const f = flow('f', async (_, { run }) => {
      const result = await run(asResult(withUndo(boom, () => Promise.reject(new Error('refund failed')))));
      if (!result.ok) throw result.error;
    });
    expect((await failure(f())).undoErrors.map(({ cause }) => cause)).toMatchObject([{ message: 'refund failed' }]);
  });
});
