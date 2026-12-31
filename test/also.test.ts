import { describe, expect, it, vi } from 'vitest';
import { flow, withUndo } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

describe('also', () => {
  it('runs a step and passes its input on', async () => {
    const seen: unknown[] = [];
    const f = flow<number>('f')
      .also('log', async (n) => seen.push(n))
      .also((n) => seen.push(n))
      .pipe((n) => n + 1);
    expect(await f(1)).toBe(2);
    expect(seen).toEqual([1, 1]);
  });

  it('fails and undoes like any other step', async () => {
    const undo = vi.fn();
    const f = flow<number>('f')
      .also(
        'a',
        withUndo(
          () => 'output',
          (input, { output }) => undo(input, output),
        ),
      )
      .also('b', boom);
    expect((await failure(f(1))).message).toBe('f > b: boom');
    expect(undo).toHaveBeenCalledWith(1, 'output');
  });
});
