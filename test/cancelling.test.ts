import { describe, expect, it, vi } from 'vitest';
import { flow } from '../src/index.ts';
import type { Scope } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

describe('cancelling', () => {
  it('starts no further step, and rejects with the reason as cause', async () => {
    const controller = new AbortController();
    const second = vi.fn();
    const f = flow('f')
      .pipe('first', () => controller.abort('user left'))
      .pipe('second', second);
    const error = await failure(f(undefined, { signal: controller.signal }));
    expect([error.path, error.cause]).toEqual([['f', 'first'], 'user left']);
    expect(second).not.toHaveBeenCalled();
  });

  it('rejects at once when a step ignores the signal', async () => {
    const f = flow('f').pipe('deaf', () => sleep(10_000));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'deaf']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('names the innermost step, also through run()', async () => {
    const deaf = flow('deaf')
      .pipe('first', () => sleep(1))
      .pipe('second', () => sleep(10_000));
    const f = flow('f').pipe('route', (_, { run }) => run(deaf, undefined));
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(30) }));
    expect(error.path).toEqual(['f', 'route', 'deaf', 'second']);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('does not report an earlier failure that the step already handled', async () => {
    const f = flow('f').pipe('step', async (_, { run }) => {
      await run(boom, undefined).catch(() => {});
      await sleep(10_000);
    });
    const error = await failure(f(undefined, { signal: AbortSignal.timeout(5) }));
    expect([error.path, (error.cause as Error).name]).toEqual([['f', 'step'], 'TimeoutError']);
  });

  it('cancels thenables, such as Knex and Drizzle queries, like promises', async () => {
    const query = () => ({ then: (resolve: (row: string) => void) => void setTimeout(resolve, 10_000, 'row') });
    const error = await failure(flow('f').pipe(query)(undefined, { signal: AbortSignal.timeout(5) }));
    expect(error.path).toEqual(['f', 'query']);
  });
});

describe('steps started with run() end with the step that started them', () => {
  it('aborts the ones that nobody waits for any more', async () => {
    const aborted = vi.fn();
    const slow = (_: void, { signal }: Scope) => new Promise<never>(() => signal.addEventListener('abort', aborted));
    await flow('f').pipe('race', (_, { run }) => Promise.race([sleep(5), run(slow, undefined)]))();
    expect(aborted).toHaveBeenCalledOnce();
  });

  it('starts nothing new afterwards, whether or not the step used run() before', async () => {
    for (const usedBefore of [true, false]) {
      const late = vi.fn();
      let ended: Promise<unknown> | undefined;
      await flow('f').pipe('step', (_, { run }) => {
        if (usedBefore) void run(() => {}, undefined);
        ended = sleep(5).then(() => run(late, undefined));
      })();
      await expect(ended).rejects.toThrow('the step that started it has ended');
      expect(late).not.toHaveBeenCalled();
    }
  });

  it('starts nothing new after the step failed', async () => {
    const charge = vi.fn();
    let paid: Promise<unknown> | undefined;
    const f = flow('f').pipe('both', (_, { run }) => {
      paid = sleep(5).then(() => run(charge, undefined));
      return Promise.all([boom(), paid]);
    });
    await failure(f());
    await expect(paid).rejects.toThrow('boom');
    expect(charge).not.toHaveBeenCalled();
  });

  it('does not wait for one that never ends when another fails', async () => {
    const f = flow('f').pipe('both', (_, { run }) =>
      Promise.all([run(boom, undefined), run(() => new Promise<never>(() => {}), undefined)]),
    );
    expect((await failure(f())).path).toEqual(['f', 'both', 'boom']);
  });
});
