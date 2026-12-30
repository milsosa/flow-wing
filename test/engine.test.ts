import { describe, expect, it } from 'vitest';
import { all, flow } from '../src/index.ts';
import type { Engine } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

describe('engine', () => {
  it('runs every step, nested ones and undos included', async () => {
    const seen: string[] = [];
    const engine: Engine = {
      run: ({ kind, path }, execute) => {
        seen.push(`${kind} ${path.join(' > ')}`);
        return execute();
      },
    };
    const f = flow('f')
      .also('a', () => 1, { undo: () => {} })
      .pipe('both', all({ b: () => 2, c: boom }));
    await failure(f(undefined, { engine }));
    expect(seen).toEqual([
      'step f',
      'step f > a',
      'step f > both',
      'step f > both > b',
      'step f > both > c',
      'undo f > undo a',
    ]);
  });

  it('can answer instead of a step, which the hooks are not told about', async () => {
    const seen: string[] = [];
    const engine: Engine = { run: async ({ name }, execute) => (name === 'boom' ? 'saved' : execute()) };
    const f = flow('f').pipe(boom);
    expect(await f(undefined, { engine, hooks: { onStart: ({ name }) => seen.push(name) } })).toBe('saved');
    expect(seen).toEqual(['f']);
  });

  it('fails the step when it throws, like the step would', async () => {
    const engine: Engine = {
      run: ({ name }, execute) => (name === 'a' ? Promise.reject(new Error('no engine')) : execute()),
    };
    const error = await failure(flow('f').pipe('a', () => 1)(undefined, { engine }));
    expect(error.message).toBe('f > a: no engine');
  });
});
