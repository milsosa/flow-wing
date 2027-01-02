import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { asResult, each, flow, withUndo } from '../src/index.ts';
import type { FlowError, FlowScope, RetryOptions, Scope, Step, StepOptions } from '../src/index.ts';
import { sleep as wait } from '../src/internal/timers.ts';
import { boom, failure, sleep } from './helpers.ts';

/** Fails with each message in turn, then returns 'done'. */
const failsWithEachOf = (...messages: string[]) =>
  vi.fn<(input: string) => Promise<string>>(async () => {
    const message = messages.shift();
    if (message) throw new Error(message);
    return 'done';
  });
const neverEnds = () => new Promise<never>(() => {});

/** Calls one step with options, from a flow. */
const runStepWith = <Out>(step: Step<string, Out>, options: StepOptions, signal?: AbortSignal) =>
  flow('f', (input: string, { run }) => run(step, input, options))('in', signal && { signal });

describe('retry', () => {
  it('runs the step again with the same input until it works', async () => {
    const step = failsWithEachOf('1', '2');
    const output = runStepWith(step, { retry: { attempts: 3, delay: 0 } });
    expectTypeOf(output).resolves.toEqualTypeOf<string>();
    expect(await output).toBe('done');
    expect(step.mock.calls.map(([input]) => input)).toEqual(['in', 'in', 'in']);
  });

  it('gives up with the last error', async () => {
    const step = failsWithEachOf('1', '2', '3');
    const load = flow('load', (input: string, { run }) => run(step, input));
    const error = await failure(runStepWith(load, { retry: { attempts: 2, delay: 0 } }));
    expect(error.message).toBe(`f > load > ${step.name}: 2`);
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('only tries failures again that pass `shouldRetry`', async () => {
    const step = failsWithEachOf('busy', 'declined');
    const shouldRetry = ({ cause }: FlowError) => (cause as Error).message === 'busy';
    const error = await failure(runStepWith(step, { retry: { attempts: 5, delay: 0, shouldRetry } }));
    expect(error.cause).toMatchObject({ message: 'declined' });
    expect(step).toHaveBeenCalledTimes(2);
  });

  describe('waits', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    /** How long it waits before each other try, eleven of them unless `attempts` says otherwise. */
    const waits = async (retry: Partial<RetryOptions>) => {
      const times: number[] = [];
      const step = () => {
        times.push(performance.now());
        return boom();
      };
      const failed = failure(runStepWith(step, { retry: { attempts: 12, ...retry } }));
      await vi.runAllTimersAsync();
      await failed;
      return times.slice(1).map((time, i) => Math.round(time - times[i]!));
    };
    const doubling = (first: number) => Array.from({ length: 11 }, (_, i) => Math.min(first * 2 ** i, 30_000));

    it('twice as long after each failure, from 200 ms up to 30 seconds', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(1);
      expect(await waits({})).toEqual(doubling(200));
      expect(await waits({ delay: 50 })).toEqual(doubling(50));
    });

    it('for a random time in the longer half, so that callers don’t come back together', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      expect(await waits({})).toEqual(doubling(200).map((ms) => ms / 2));
    });

    it('never less than you asked for, if that is over 30 seconds', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(1);
      expect(new Set(await waits({ delay: 60_000 }))).toEqual(new Set([60_000]));
    });

    it('always the same with a constant backoff', async () => {
      expect(new Set(await waits({ delay: 50, backoff: 'constant' }))).toEqual(new Set([50]));
      expect(new Set(await waits({ backoff: 'constant' }))).toEqual(new Set([200]));
    });

    it('not at all with a delay of 0, however often it fails', async () => {
      expect(await waits({ delay: 0, attempts: 1100 })).toEqual(Array(1099).fill(0));
    });

    it('as long as your own function says', async () => {
      const delay = vi.fn((failures: number) => failures * 10);
      expect(await waits({ delay })).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
      expect(delay.mock.calls.slice(0, 2)).toEqual([[1], [2]]);
    });
  });

  it('can be a function that decides after each failure', async () => {
    const step = failsWithEachOf('1', '2', '3');
    const retry = vi.fn((_: FlowError, failures: number) => failures < 2 && 0);
    expect((await failure(runStepWith(step, { retry }))).cause).toMatchObject({ message: '2' });
    expect(retry.mock.calls.map(([{ cause }, failures]) => [(cause as Error).message, failures])).toEqual([
      ['1', 1],
      ['2', 2],
    ]);
  });

  it.each<[string, StepOptions['retry'], string]>([
    ['throws', boom, 'boom'],
    ['returns no number', () => NaN, 'NaN'],
    ['returns less than 0', () => -1, '-1'],
    ['returns more than a timer can wait', { attempts: 2, delay: () => 2 ** 31 }, '2147483648'],
  ])('fails the step if your function %s, and still tells why the step failed', async (_, retry, got) => {
    const why =
      got === 'boom'
        ? got
        : `the wait before another try must be from 0 to 2147483647 ms, which is 24.8 days, got ${got}`;
    const step = vi.fn(boom);
    const load = flow('load', (__: string, { run }) => run(step, undefined));
    const error = await failure(runStepWith(load, { retry: retry! }));
    expect(error.path).toEqual(['f', 'load']);
    expect(error.cause).toMatchObject({
      message: `could not decide whether to try again: ${why}`,
      cause: { path: ['f', 'load', step.name], cause: { message: 'boom' } },
    });
    expect(step).toHaveBeenCalledOnce();
  });

  it('stops waiting when the run is cancelled, and leaves no timer or listener behind', async () => {
    const { signal } = new AbortController();
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    await wait(1, signal);
    expect(clear).toHaveBeenCalledOnce();
    expect(getEventListeners(signal, 'abort')).toEqual([]);
    clear.mockRestore();

    const cancelled = AbortSignal.abort();
    await wait(60_000, cancelled);
    expect(getEventListeners(cancelled, 'abort')).toEqual([]);

    const step = failsWithEachOf('1');
    const retry = { attempts: 2, delay: 60_000 };
    const error = await failure(runStepWith(step, { timeout: 60_000, retry }, AbortSignal.timeout(5)));
    expect(error.path).toEqual(['f', step.name]);
    expect(error.cause).toMatchObject({ name: 'TimeoutError' });
    expect(step).toHaveBeenCalledOnce();
  });

  it('does not wait at all when your function cancels the run', async () => {
    const stop = new AbortController();
    const retry = () => (stop.abort('left'), 60_000);
    expect((await failure(runStepWith(boom, { retry }, stop.signal))).cause).toBe('left');
  });

  it('is not asked after the run was cancelled', async () => {
    const controller = new AbortController();
    const retry = vi.fn(() => 0);
    const cancel = () => controller.abort(new Error('stop')) ?? boom();
    await failure(runStepWith(cancel, { retry }, controller.signal));
    expect(retry).not.toHaveBeenCalled();
  });

  // Another try would charge the card twice.
  it('stops when an undo failed, and reports it', async () => {
    const step = failsWithEachOf('no courier');
    const pay = flow('pay', async (order: string, { run }) => {
      await run(withUndo(() => {}, boom));
      return run(step, order);
    });
    const { undoErrors } = await failure(runStepWith(pay, { retry: { attempts: 2, delay: 0 } }));
    expect(undoErrors.map(({ cause }) => cause)).toEqual([expect.objectContaining({ message: 'boom' })]);
    expect(step).toHaveBeenCalledOnce();
  });
});

describe('timeout', () => {
  it('says where and how long', async () => {
    const load = flow('load', (_: string, { run }) => run(neverEnds));
    expect((await failure(runStepWith(load, { timeout: 5 }))).message).toBe(
      'f > load > neverEnds: took longer than 5 ms',
    );
  });

  it('gives every try the full time', async () => {
    let calls = 0;
    const slowTwice = () => (++calls < 3 ? sleep(10_000) : sleep(30).then(() => 'done'));
    expect(await runStepWith(slowTwice, { timeout: 50, retry: { attempts: 3, delay: 0 } })).toBe('done');
  });

  it('aborts the signal of the step, and only that one', async () => {
    const signals: AbortSignal[] = [];
    const listen = (_: string, { signal }: Scope) => {
      signals.push(signal);
      return neverEnds();
    };
    await flow('f', async (input: string, { run, signal }) => {
      await run(asResult(listen), input, { timeout: 5 });
      signals.push(signal);
      expect(signals.map(({ aborted }) => aborted)).toEqual([true, false]);
    })('in');
  });

  it('limits thenables, such as Knex and Drizzle queries, like promises', async () => {
    const query = () => ({ then: () => {} });
    expect((await failure(runStepWith(query, { timeout: 5 }))).cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('leaves no timer behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await runStepWith(failsWithEachOf(), { timeout: 60_000 });
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('does not start a step of a run that was already cancelled', async () => {
    const step = failsWithEachOf();
    const late = flow('late', async (input: string, { run }) => {
      await sleep(20).catch(() => {});
      return run(step, input, { timeout: 100 });
    });
    await failure(runStepWith(late, { timeout: 5 }));
    await sleep(30);
    expect(step).not.toHaveBeenCalled();
  });
});

describe('wrong values fail at once, before the step is called', () => {
  const tooLong = 2 ** 31;
  it.each<StepOptions>([
    ...[0, -1, 1.5, NaN, Infinity].flatMap((n) => [{ timeout: n }, { retry: { attempts: n } }]),
    ...[-1, NaN, tooLong].map((delay) => ({ retry: { attempts: 2, delay } })),
    { timeout: tooLong },
  ])('%o', async (options) => {
    const step = failsWithEachOf();
    expect((await failure(runStepWith(step, options))).cause).toBeInstanceOf(RangeError);
    expect(step).not.toHaveBeenCalled();
    expect(() => each(step, options)).toThrow(RangeError);
    expect(() => flow('f', step, options)).toThrow(RangeError);
    expect(() => withUndo(step, step, options)).toThrow(RangeError);
  });

  it.each<[StepOptions & { concurrency?: number }, string]>([
    [{ timeout: 1.5 }, 'timeout must be a positive integer, got 1.5'],
    [{ timeout: tooLong }, 'timeout must be from 0 to 2147483647 ms, which is 24.8 days, got 2147483648'],
    [{ retry: { attempts: 0 } }, 'attempts must be a positive integer, got 0'],
    [{ retry: { attempts: 2, delay: -1 } }, 'delay must be from 0 to 2147483647 ms, which is 24.8 days, got -1'],
    [{ concurrency: 0 }, 'concurrency must be a positive integer, got 0'],
  ])('%o says what is wrong', (options, message) => {
    expect(() => each(boom, options)).toThrow(new RangeError(message));
  });

  it('but the longest wait that a timer can take is fine', () => {
    const longest = tooLong - 1;
    expect(() => each(boom, { timeout: longest, retry: { attempts: 1, delay: longest } })).not.toThrow();
  });
});

describe('what the options count for', () => {
  it('in each, for every item on its own', async () => {
    const wait = (ms: number) => sleep(ms).then(() => ms);
    const f = flow('f', (list: number[], { run }) => run(each(asResult(wait), { timeout: 40 }), list));
    expect((await f([1, 10_000, 2])).map(({ ok }) => ok)).toEqual([true, false, true]);
  });

  it('on a list, for all its items together', async () => {
    const f = flow('f', (list: number[], { run }) => run(each(sleep), list, { timeout: 20 }));
    expect((await failure(f([1, 10_000]))).path).toEqual(['f', 'each', '[1]']);
  });

  it('through asResult, for the step inside', async () => {
    const step = failsWithEachOf('1');
    expect(await runStepWith(asResult(step), { retry: { attempts: 2, delay: 0 } })).toEqual({
      ok: true,
      value: 'done',
    });
  });

  it('on a flow, for all its steps together, also when they come with the flow', async () => {
    const log: string[] = [];
    const steps = async (input: string, { run }: FlowScope) => {
      await run(() => void log.push(input));
      if (log.length < 2) boom();
    };
    const twoAttempts: StepOptions = { retry: { attempts: 2, delay: 0 } };
    await runStepWith(flow('load', steps), twoAttempts);
    expect(log.splice(0)).toEqual(['in', 'in']);
    const load = flow('load', steps, twoAttempts);
    await load('alone');
    expect(log.splice(0)).toEqual(['alone', 'alone']);
    await runStepWith(load, { timeout: 1000 }); // added to its own
    expect(log.splice(0)).toEqual(['in', 'in']);
    await failure(runStepWith(load, { retry: false }));
    expect(log).toEqual(['in']);
  });

  it('not for the undo, which has its own', async () => {
    const charge = vi.fn(boom);
    const refund = failsWithEachOf('1', '2');
    const step = withUndo(charge, refund, { retry: { attempts: 3, delay: 0 } });
    expect((await failure(runStepWith(step, { retry: false }))).undoErrors).toEqual([]);
    expect([charge, refund].map((fn) => fn.mock.calls.length)).toEqual([1, 3]);
  });

  it('for the step before its undo starts, and for both before asResult answers', async () => {
    const log: string[] = [];
    const charge = () => {
      log.push('charge');
      return neverEnds();
    };
    const step = asResult(withUndo(charge, (_, { output }) => log.push(`refund ${output}`)));
    const { ok } = await runStepWith(step, { timeout: 5, retry: { attempts: 2, delay: 0 } });
    expect([...log, ok]).toEqual(['charge', 'charge', 'refund undefined', false]);
  });
});

describe('what a failed step had finished is undone', () => {
  /** Holds offers. The hotel is full the first time. */
  const setup = () => {
    const log: string[] = [];
    let full = true;
    const hold = async (offer: string) => {
      if (offer === 'hotel') await sleep(5);
      if (offer === 'hotel' && full) {
        full = false;
        throw new Error('full');
      }
      log.push(`hold ${offer}`);
    };
    const holdOffer = withUndo(hold, (offer: string) => log.push(`release ${offer}`));
    const holdBoth = flow('holdBoth', (_: string, { run }) => run(each(holdOffer), ['flight', 'hotel']));
    return { log, holdOffer, holdBoth };
  };

  it('before `asResult` carries on', async () => {
    const { log, holdBoth } = setup();
    await runStepWith(asResult(holdBoth), {});
    expect(log).toEqual(['hold flight', 'release hotel', 'release flight']);
  });

  it('before another try', async () => {
    const { log, holdBoth } = setup();
    await runStepWith(holdBoth, { retry: { attempts: 2, delay: 0 } });
    expect(log).toEqual(['hold flight', 'release hotel', 'release flight', 'hold flight', 'hold hotel']);
  });

  it('when a `timeout` stops it', async () => {
    const { log, holdOffer } = setup();
    const slow = flow('slow', async (_: string, { run }) => {
      await run(holdOffer, 'flight');
      await neverEnds();
    });
    await runStepWith(asResult(slow), { timeout: 20 });
    expect(log).toEqual(['hold flight', 'release flight']);
  });
});
