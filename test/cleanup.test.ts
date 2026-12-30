// What happens to steps that nobody waits for any more, and to undos that fail. Most of these come from a review of version 3.
import { describe, expect, it, vi } from 'vitest';
import { all, attempt, flow, FlowError, retry, timeout, wrap } from '../src/index.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const fail = (message: string) => () => Promise.reject(new Error(message));
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.unreachable('it should have failed'),
    (error: unknown) => error as FlowError,
  );
const undoMessages = (error: FlowError) => error.undoErrors.map(({ message }) => message.split(': ').at(-1));

/** Charges, then does `next`. The refund always fails, so the money is still gone. */
const pay = <Out>(next: () => Out) =>
  flow('pay')
    .tap('charge', () => {}, { undo: fail('refund failed') })
    .pipe('next', next);

describe('a failed undo is always reported', () => {
  it('when a sibling in all() caused the failure', async () => {
    const f = flow('f').pipe(all({ pay: pay(() => sleep(5000)), other: () => sleep(20).then(fail('other')) }));
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });

  it('when several steps started with run() are cancelled', async () => {
    const f = flow('f').pipe('both', (_, { run }) =>
      Promise.all([
        run(
          flow('fine').pipe(() => sleep(5000)),
          undefined,
        ),
        run(
          pay(() => sleep(5000)),
          undefined,
        ),
      ]),
    );
    expect(undoMessages(await failure(f(undefined, { signal: AbortSignal.timeout(20) })))).toEqual(['refund failed']);
  });

  it('when an attempt() is thrown again, as in the README', async () => {
    const f = flow('f')
      .pipe(attempt(pay(fail('no courier'))))
      .pipe('answer', (result) => {
        if (!result.ok) throw result.error;
      });
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });

  // Another try would charge the card twice.
  it('by retry(), which then stops trying', async () => {
    let tries = 0;
    const f = flow('f').pipe(
      retry(
        pay(() => (++tries === 1 ? fail('no courier')() : 'shipped')),
        { attempts: 2 },
      ),
    );
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });
});

describe('thenables, such as Knex and Drizzle queries, are limited and cancelled like promises', () => {
  const query = () => ({ then: (resolve: (row: string) => void) => void setTimeout(resolve, 500, 'row') });

  it('timeout', async () => {
    const start = performance.now();
    await failure(flow('f').pipe(timeout(query, 20))());
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('a step started with run() is undone, even if its parent did not wait for it', () => {
  it('the loser of a Promise.race', async () => {
    const log: string[] = [];
    const slow = flow('slow').tap('hold', () => sleep(50).then(() => log.push('hold')), {
      undo: () => log.push('release'),
    });
    const f = flow('f')
      .pipe('race', (_, { run }) => Promise.race([sleep(5), run(slow, undefined)]))
      .pipe('ship', fail('no courier'));
    await failure(f());
    await sleep(100);
    expect(log).toEqual(['release', 'hold']); // JavaScript can't stop `hold`, but its undo ran
  });
});

describe('steps started with run() end with the step that started them', () => {
  it('fails the step if one of them can not be undone', async () => {
    const f = flow('f').pipe('race', (_, { run }) =>
      Promise.race([
        sleep(5),
        run(
          pay(() => sleep(5000)),
          undefined,
        ),
      ]),
    );
    const error = await failure(f());
    expect(error.path).toEqual(['f', 'race']);
    expect(undoMessages(error)).toEqual(['refund failed']);
  });

  it('starts nothing new afterwards', async () => {
    const late = vi.fn();
    let ended: Promise<unknown> | undefined;
    await flow('f').pipe('step', (_, { run }) => {
      void run(() => {}, undefined);
      ended = sleep(5).then(() => run(late, undefined));
    })();
    await expect(ended).rejects.toThrow('the step that started it has ended');
    expect(late).not.toHaveBeenCalled();
  });
});

describe('a step that fails does not wait for steps that will never end', () => {
  it('Promise.all of two run() calls', async () => {
    const f = flow('f').pipe('both', (_, { run }) =>
      Promise.all([run(fail('fast'), undefined), run(() => new Promise<never>(() => {}), undefined)]),
    );
    expect(await Promise.race([failure(f()), sleep(1000)])).toBeInstanceOf(FlowError);
  });
});

describe('limits', () => {
  it('wrap: a signal given to call() adds to the one of the run, it does not replace it', async () => {
    const slow = wrap(
      () => sleep(500),
      (_, __, call) => call(AbortSignal.timeout(5000)),
    );
    const start = performance.now();
    await failure(flow('f').pipe(slow)(undefined, { signal: AbortSignal.timeout(20) }));
    expect(performance.now() - start).toBeLessThan(200);
  });

  // Node can't wait longer than 2^31 - 1 ms (24.8 days), and then waits 1 ms. The same goes for the delay of retry().
  it('timeout: a very long one is not a very short one', async () => {
    const run = async () => flow('f').pipe(timeout(() => sleep(20).then(() => 'fine'), 2 ** 31))();
    await expect(run().catch((e: unknown) => (e instanceof RangeError ? 'fine' : e))).resolves.toBe('fine');
  });

  it('hooks: runInside can not fail a step, skip it or run it twice', async () => {
    const step = vi.fn(() => 1);
    for (const runInside of [() => {}, (_: unknown, call: () => void) => (call(), call())]) {
      expect(await flow('f').pipe(step)(undefined, { hooks: { runInside } })).toBe(1);
    }
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('hooks: ms is how long the step took', async () => {
    const took: number[] = [];
    await flow('f').pipe(() => sleep(50))(undefined, { hooks: { onEnd: (_, { ms }) => took.push(ms) } });
    await failure(
      flow('f').pipe(() => sleep(50).then(fail('x')))(undefined, { hooks: { onEnd: (_, { ms }) => took.push(ms) } }),
    );
    expect(took).toHaveLength(4);
    for (const ms of took) expect(ms).toSatisfy((n: number) => n > 45 && n < 200);
  });
});
