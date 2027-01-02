import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { asResult, createFlow, each, flow, withUndo } from '../src/index.ts';
import type { FlowError, FlowScope, Plugin, Scope, Step } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

const hang = () => sleep(10_000);
const rejectWith = (message: string) => () => Promise.reject(new Error(message));
const undoMessages = (error: FlowError) => error.undoErrors.map(({ message }) => message.split(': ').at(-1));

/** Steps that log what they do, and an order with two of them that can be undone. */
const setup = () => {
  const log: string[] = [];
  const logStep = (text: string) => async () => {
    await sleep(1);
    log.push(text);
  };
  const reserve = withUndo(logStep('reserve'), logStep('release'));
  const charge = withUndo(logStep('charge'), logStep('refund'));
  /** Reserves, charges, and then does `next`. */
  const orderThen = (next: Step<void, unknown> = () => {}) =>
    flow('order', async (_, { run }) => {
      await run(reserve);
      await run(charge);
      await run(next);
    });
  return { log, logStep, reserve, orderThen };
};
const orderAndItsUndo = ['reserve', 'charge', 'refund', 'release'];

describe('undo', () => {
  it('does nothing when the flow works', async () => {
    const { log, orderThen } = setup();
    await orderThen()();
    expect(log).toEqual(['reserve', 'charge']);
  });

  it('undoes in reverse before rejecting', async () => {
    const { log, orderThen } = setup();
    expect((await failure(orderThen(boom)())).message).toBe('order > boom: boom');
    expect(log).toEqual(orderAndItsUndo);
  });

  it('undoes before rejecting when the run is cancelled, wherever the flow sits', async () => {
    const { log, orderThen } = setup();
    const order = orderThen(hang);
    const both = flow('both', (_, { run }) => Promise.all([run(hang), run(order)]));
    for (const f of [order, both]) {
      expect((await failure(f(undefined, { signal: AbortSignal.timeout(30) }))).cause).toMatchObject({
        name: 'TimeoutError',
      });
      expect(log.splice(0)).toEqual(orderAndItsUndo);
    }
  });

  it('undoes a finished inner flow when the outer one fails', async () => {
    const { log, orderThen } = setup();
    const order = orderThen();
    const f = flow('f', async (_, { run }) => {
      await run(order);
      boom();
    });
    await failure(f());
    expect(log).toEqual(orderAndItsUndo);
  });

  it('waits for the others to undo when one of several fails', async () => {
    const { log, orderThen } = setup();
    const order = orderThen(hang);
    const late = () => sleep(20).then(boom);
    const f = flow('f', (_, { run }) => Promise.all([run(order), run(late)]));
    expect((await failure(f())).path).toEqual(['f', 'late']);
    expect(log).toEqual(orderAndItsUndo);
  });

  it('uses the undo of a flow instead of the ones inside it', async () => {
    const { log, logStep, orderThen } = setup();
    const order = withUndo(orderThen(), logStep('cancel order'));
    await failure(flow('f', (_, { run }) => run(order).then(boom))());
    expect(log).toEqual(['reserve', 'charge', 'cancel order']);
  });

  it('runs the undos inside a flow that failed halfway, and then the one around it', async () => {
    const { log, logStep, orderThen } = setup();
    const order = withUndo(orderThen(boom), logStep('cancel order'));
    await failure(flow('f', (_, { run }) => run(order))());
    expect(log).toEqual([...orderAndItsUndo, 'cancel order']);
  });

  it('also undoes a step that failed, because it may have done its work', async () => {
    const undo = vi.fn();
    const charge = withUndo(boom, undo);
    await failure(flow('f', (n: number, { run }) => run(charge, n))(7));
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({ output: undefined }));
  });

  it('undoes a step that failed at once, when the flow carries on', async () => {
    const { log, logStep } = setup();
    const charge = withUndo(boom, logStep('refund'));
    const note = logStep('note');
    const carryOn = [
      (_: void, { run }: FlowScope) => run(asResult(charge)),
      (_: void, { run }: FlowScope) => run(charge).catch(() => 'not charged'),
    ];
    for (const pay of carryOn) {
      await flow('f', async (_, scope) => {
        await pay(_, scope);
        await scope.run(note);
      })();
      expect(log.splice(0)).toEqual(['refund', 'note']);
    }
  });

  it('is not undone itself when the flow fails later', async () => {
    const { log, logStep } = setup();
    const refund = flow('refund', (_: unknown, { run }) => run(withUndo(logStep('refund'), logStep('charge again'))));
    const charge = withUndo(boom, refund);
    const f = flow('f', async (_, { run }) => {
      await run(asResult(charge));
      await run(boom);
    });
    await failure(f());
    expect(log).toEqual(['refund']);
  });

  it('waits for an earlier try of a step inside, which has an undo of its own', async () => {
    const { log, logStep } = setup();
    let tries = 0;
    const charge = async () => {
      if (++tries > 1) return;
      await sleep(60); // it takes too long, and goes on after that
      log.push('charged late');
    };
    const retry = { attempts: 2, delay: 0 };
    const pay = flow('pay', (_, { run }) =>
      run(withUndo(charge, logStep('refund')), undefined, { timeout: 40, retry }),
    );
    await failure(flow('f', (_, { run }) => run(withUndo(pay, logStep('refund all'))).then(boom))());
    expect(log).toEqual(['charged late', 'refund all']);
  });

  it('waits for a step that a plugin stopped waiting for', async () => {
    const { log, logStep } = setup();
    const impatient: Plugin<true> = {
      async run(_, step) {
        step.execute().catch(() => {});
        await sleep(5);
        throw new Error('no time');
      },
    };
    const appFlow = createFlow({ plugins: { impatient: { ...impatient, skipUndo: true } } });
    const charge = () => sleep(30).then(() => void log.push('charged late'));
    const f = appFlow('f', (_, { run }) => run(withUndo(charge, logStep('refund')), undefined, { impatient: true }));
    await failure(f());
    expect(log).toEqual(['charged late', 'refund']);
  });

  it('is named after its step', async () => {
    const charge = withUndo(boom, boom);
    expect(charge.name).toBe('boom');
    const { undoErrors } = await failure(flow('f', (_, { run }) => run(charge))());
    expect(undoErrors.map(({ path }) => path)).toEqual([['f', 'undo boom']]);
  });

  it('gets the input, the output and the context', async () => {
    const undo = vi.fn();
    const charge = withUndo(
      (n: number) => `charge ${n}`,
      (input, { output, context }: Scope<{ db: string }> & { output: string | undefined }) =>
        undo(input, output, context.db),
    );
    withUndo(
      (n: number) => `charge ${n}`,
      (input, { output }) => {
        expectTypeOf(input).toEqualTypeOf<number>();
        expectTypeOf(output).toEqualTypeOf<string | undefined>();
      },
    );
    // A step and its undo may need different things. Without a type of its own, the undo has the context of the step.
    const both = withUndo(
      (_: void, { context }: Scope<{ db: string }>) => context.db,
      (_, { context }: Scope<{ mail: number }>) => context.mail,
    );
    expectTypeOf(both).toEqualTypeOf<Step<void, Promise<string>, { db: string } & { mail: number }>>();
    withUndo(
      (_: void, { context }: Scope<{ db: string }>) => context.db,
      (_, { context }) => expectTypeOf(context).toEqualTypeOf<{ db: string }>(),
    );
    const f = flow('f', (n: number, { run }: FlowScope<{ db: string }>) => run(charge, n).then(boom));
    await failure(f(7, { context: { db: 'main' } }));
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, 'charge 7', 'main');
  });

  it('can be a flow, which is waited for when it takes too long', async () => {
    const { log, logStep } = setup();
    const lock = withUndo(logStep('lock'), logStep('unlock'));
    const cancel = flow('cancel', async (_, { run }) => {
      await run(lock);
      await run(hang);
    });
    const order = withUndo(boom, cancel, { timeout: 30 });
    const { undoErrors } = await failure(flow('f', (_, { run }) => run(order))());
    expect(undoErrors.map(({ path }) => path)).toEqual([['f', 'undo boom', 'hang']]);
    expect(log).toEqual(['lock', 'unlock']);
  });

  it('keeps the options of a flow that it was made from', async () => {
    const tries = vi.fn(boom);
    const cancel = flow('cancel', tries, { retry: { attempts: 3, delay: 0 } });
    await failure(flow('f', (_, { run }) => run(withUndo(boom, cancel)))());
    expect(tries).toHaveBeenCalledTimes(3);
  });

  it('also runs for a step that another one calls directly, without `run`', async () => {
    const refund = vi.fn();
    const charge = withUndo(function charge(amount: number) {
      if (amount > 100) boom();
      return `paid ${amount}`;
    }, refund);
    const pay = (amount: number, scope: Scope) => charge(amount, scope);
    const paid: string[] = [];
    const f = flow('f', async (amount: number, { run }) => {
      paid.push(await run(pay, amount));
      await run(boom);
    });
    await failure(f(5));
    expect([paid, refund.mock.calls.map(([amount]) => amount)]).toEqual([['paid 5'], [5]]);
    expect((await failure(f(500))).path).toEqual(['f', 'pay', 'charge']);
  });

  it('undoes the steps that need an open resource before closing it', async () => {
    const { log, orderThen } = setup();
    const order = orderThen(boom);
    const f = flow('f', async (_, { run }) => {
      await using lock = { name: 'lock', [Symbol.asyncDispose]: async () => void log.push('unlock') };
      log.push(lock.name);
      return await run(order);
    });
    await failure(f());
    expect(log).toEqual(['lock', ...orderAndItsUndo, 'unlock']);
  });

  it('carries on when an undo fails, and reports both errors', async () => {
    const { log, logStep, reserve } = setup();
    const charge = withUndo(function charge() {}, boom);
    const ship = rejectWith('no courier');
    const f = flow('order', async (_, { run }) => {
      await run(reserve);
      await run(charge);
      await run(logStep('pack'));
      await run(ship);
    });
    const error = await failure(f());
    expect(log).toEqual(['reserve', 'pack', 'release']);
    expect(error.cause).toMatchObject({ message: 'no courier' });
    expect(error.message).toBe('order > step: no courier; could not undo: order > undo charge: boom');
  });
});

/** Charges, then does `next`. The refund always fails, so the money is still gone. */
const payThen = (next: Step<void, unknown>) => {
  const charge = withUndo(() => {}, rejectWith('refund failed'));
  return flow('pay', async (_, { run }) => {
    await run(charge);
    await run(next);
  });
};

describe('a failed undo is always reported', () => {
  it('when another step caused the failure', async () => {
    const pay = payThen(hang);
    const other = () => sleep(20).then(boom);
    expect(undoMessages(await failure(flow('f', (_, { run }) => Promise.all([run(pay), run(other)]))()))).toEqual([
      'refund failed',
    ]);
  });

  it('when what had finished is undone', async () => {
    const pay = payThen(() => {});
    const f = flow('f', (_, { run }) => run(pay).then(boom));
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });

  it('when several steps are cancelled', async () => {
    const succeedsToUndo = flow('succeedsToUndo', (_, { run }) => run(hang));
    const pay = payThen(hang);
    const f = flow('f', (_, { run }) => Promise.all([run(succeedsToUndo), run(pay)]));
    expect(undoMessages(await failure(f(undefined, { signal: AbortSignal.timeout(20) })))).toEqual(['refund failed']);
  });

  it('when nobody waited for the step, and then the flow fails', async () => {
    const pay = payThen(hang);
    const error = await failure(flow('f', (_, { run }) => Promise.race([sleep(5), run(pay)]))());
    expect(error.message).toMatch(/^f: could not undo a step that was no longer needed; could not undo: /);
    expect(undoMessages(error)).toEqual(['refund failed']);
  });

  it('but does not fail a flow that already handled it', async () => {
    const pay = payThen(boom);
    expect(await flow('f', (_, { run }) => run(pay).catch(() => 'told a person'))()).toBe('told a person');
  });
});

describe('what a failed step had finished is undone, also when the flow carries on', () => {
  /** Holds offers, but the hotel is full. */
  const setupOffers = () => {
    const log: string[] = [];
    const hold = async (offer: string) => {
      if (offer === 'hotel') await sleep(5).then(rejectWith('full'));
      log.push(`hold ${offer}`);
    };
    const holdOffer = withUndo(hold, (offer: string) => log.push(`release ${offer}`));
    return { log, holdAll: each(holdOffer) };
  };

  it('by each()', async () => {
    const { log, holdAll } = setupOffers();
    const f = flow('f', (offers: string[], { run }) => run(holdAll, offers).catch(() => 'nothing held'));
    expect(await f(['flight', 'hotel'])).toBe('nothing held');
    expect(log).toEqual(['hold flight', 'release hotel', 'release flight']);
  });

  it('once, and before the steps that ran earlier', async () => {
    const { log, holdAll } = setupOffers();
    const plan = withUndo(
      () => log.push('plan'),
      () => log.push('drop the plan'),
    );
    const f = flow('f', async (offers: string[], { run }) => {
      await run(plan);
      await run(holdAll, offers);
    });
    await failure(f(['flight', 'hotel']));
    expect(log).toEqual(['plan', 'hold flight', 'release hotel', 'release flight', 'drop the plan']);
  });

  it('also if nobody waited for it, such as the loser of a Promise.race', async () => {
    const log: string[] = [];
    const slow = withUndo(
      () => sleep(50).then(() => log.push('hold')),
      () => log.push('release'),
    );
    await flow('f', (_, { run }) => Promise.race([sleep(5), run(slow)]))();
    await sleep(100);
    expect(log).toEqual(['hold', 'release']);
  });
});

describe('an undo waits until its step has really ended', () => {
  /** An upload that ignores its signal, so it carries on after the flow gave up on it. */
  const setupUpload = (upload = () => sleep(30)) => {
    const log: string[] = [];
    const save = withUndo(
      () => upload().then(() => log.push('uploaded')),
      () => log.push('deleted'),
    );
    return { log, save };
  };

  it('after a timeout, of its own or from the defaults', async () => {
    const { log, save } = setupUpload();
    await failure(flow('f', (_, { run }) => run(save, undefined, { timeout: 20 }))());
    await failure(createFlow({ timeout: 20 })('f', (_, { run }) => run(save))());
    expect(log).toEqual(['uploaded', 'deleted', 'uploaded', 'deleted']);
  });

  it('after the run was cancelled', async () => {
    const { log, save } = setupUpload();
    await failure(flow('f', (_, { run }) => run(save))(undefined, { signal: AbortSignal.timeout(5) }));
    expect(log).toEqual(['uploaded', 'deleted']);
  });

  it('with every try, also when a later one worked', async () => {
    const uploads = vi.fn(() => sleep(1)).mockImplementationOnce(() => sleep(60));
    const { log, save } = setupUpload(uploads);
    const retry = { attempts: 2, delay: 0 };
    const f = flow('f', async (_, { run }) => {
      await run(save, undefined, { timeout: 40, retry });
      log.push('next');
      boom();
    });
    await failure(f());
    expect(log).toEqual(['uploaded', 'next', 'uploaded', 'deleted']);
  });

  it('with the steps inside a flow, each as long as its own timeout allows', async () => {
    const log: string[] = [];
    const upload = flow('upload', (_, { run }) =>
      run(() => sleep(40).then(() => log.push('uploaded')), undefined, { timeout: 30 }),
    );
    for (const step of [upload, asResult(upload)] as Step<void, unknown>[]) {
      const save = withUndo(step, () => log.push('deleted'));
      await failure(createFlow({ timeout: 10 })('f', (_, { run }) => run(save).then(boom))());
      expect(log.splice(0)).toEqual(['uploaded', 'deleted']);
    }
  });

  describe('but not forever', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it.each([
      ['the timeout of the step once more', { timeout: 1000 }, 2000],
      ['5 seconds without one', { timeout: false }, 6000],
    ] as const)('at most %s', async (_, options, undoneAfter) => {
      const { log, save } = setupUpload(() => new Promise(() => {}));
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 1000);
      const failed = failure(flow('f', (_, { run }) => run(save, undefined, options))(undefined, stop));
      await vi.advanceTimersByTimeAsync(undoneAfter - 1);
      expect(log).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(log).toEqual(['deleted']);
      await failed;
    });

    it('as long as the default timeout of the app', async () => {
      const { log, save } = setupUpload(() => new Promise(() => {}));
      const stop = new AbortController();
      const failed = failure(createFlow({ timeout: 1000 })('f', (_, { run }) => run(save))(undefined, stop));
      await vi.advanceTimersByTimeAsync(500);
      stop.abort();
      await vi.advanceTimersByTimeAsync(999);
      expect(log).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(log).toEqual(['deleted']);
      await failed;
    });

    it('and not again when the flow fails long after the step was given up on', async () => {
      const upload = vi.fn(async () => {}).mockImplementationOnce(() => new Promise(() => {}));
      const { log, save } = setupUpload(upload);
      const f = flow('f', async (_, { run }) => {
        await run(save, undefined, { timeout: 1000, retry: { attempts: 2, delay: 0 } });
        await run(() => sleep(5000));
        log.push('fails');
        boom();
      });
      const failed = failure(f());
      await vi.advanceTimersByTimeAsync(6010);
      expect(log).toEqual(['uploaded', 'fails', 'deleted']);
      await failed;
    });

    it('with the timeout of the flow around it, for a step without one, and for the code of the flow', async () => {
      const hang = () => new Promise(() => {});
      for (const inner of [flow('inner', (_, { run }) => run(hang)), flow('inner', hang)]) {
        const log: string[] = [];
        const save = withUndo(inner, () => log.push('deleted'));
        const failed = failure(flow('f', (_, { run }) => run(save, undefined, { timeout: 1000 }))());
        await vi.advanceTimersByTimeAsync(1999);
        expect(log).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(log).toEqual(['deleted']);
        await failed;
      }
    });
  });
});
