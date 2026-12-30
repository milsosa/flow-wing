import { describe, expect, it, vi } from 'vitest';
import { all, flow } from '../src/index.ts';
import type { Engine } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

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

  it('is waited for by a cancelled run, because it may still say what a step did', async () => {
    const undo = vi.fn();
    const engine: Engine = {
      run: async ({ name }, execute) => (name === 'charge' ? sleep(30).then(() => 'charged before') : execute()),
    };
    const f = flow('f')
      .also('charge', () => 'charged now', { undo: (_, { output }) => undo(output) })
      .pipe('ship', () => {});
    const error = await failure(f(undefined, { engine, signal: AbortSignal.timeout(5) }));
    expect([error.path, (error.cause as Error).name]).toEqual([['f', 'ship'], 'TimeoutError']);
    expect(undo).toHaveBeenCalledExactlyOnceWith('charged before');
  });

  it('is not asked when the run was cancelled before it began', async () => {
    const run = vi.fn<Engine['run']>((_, execute) => execute());
    await failure(flow('f').pipe(boom)(undefined, { engine: { run }, signal: AbortSignal.abort() }));
    expect(run).not.toHaveBeenCalled();
  });

  it('leaves the undos of a finished inner flow to the flow around it', async () => {
    const undo = vi.fn();
    const inner = flow('inner').also('charge', () => {}, { undo });
    const engine: Engine = { run: (_, execute) => execute() };
    await failure(flow('f').pipe(inner).pipe(boom)(undefined, { engine }));
    expect(undo).toHaveBeenCalledOnce();
  });

  it('fails a step that worked when it throws, and then what the step had finished is undone', async () => {
    const log: string[] = [];
    const engine: Engine = {
      run: async ({ name }, execute) => {
        const output = await execute();
        if (name === 'pay') throw new Error('could not save');
        return output;
      },
    };
    const pay = flow('pay').also('charge', () => log.push('charge'), { undo: () => log.push('refund') });
    const f = flow('f').pipe('try', (_, { run }) => run(pay, undefined).catch(() => log.push('carry on')));
    await f(undefined, { engine });
    expect(log).toEqual(['charge', 'refund', 'carry on']);
  });
});
