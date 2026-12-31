import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { all, asResult, each, flow, retry, withUndo } from '../src/index.ts';
import type { FlowError, Step } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

const fail = (message: string) => () => Promise.reject(new Error(message));
const undoMessages = (error: FlowError) => error.undoErrors.map(({ message }) => message.split(': ').at(-1));

describe('undo', () => {
  /** Steps that log what they do, and an undo for each. */
  const setup = () => {
    const log: string[] = [];
    const act = (text: string) => async (n: number) => {
      await sleep(1);
      log.push(text);
      return n;
    };
    const order = flow<number>('order')
      .pipe('reserve', withUndo(act('reserve'), act('release')))
      .pipe('charge', withUndo(act('charge'), act('refund')));
    return { log, act, order };
  };
  const undone = ['reserve', 'charge', 'refund', 'release'];

  it('does nothing when the flow works', async () => {
    const { log, order } = setup();
    expect(await order(1)).toBe(1);
    expect(log).toEqual(['reserve', 'charge']);
  });

  it('undoes in reverse before rejecting', async () => {
    const { log, order } = setup();
    expect((await failure(order.pipe('ship', boom)(1))).message).toBe('order > ship: boom');
    expect(log).toEqual(undone);
  });

  it('undoes before rejecting when the run is cancelled, wherever the flow sits', async () => {
    const hang = () => sleep(10_000);
    for (const inside of ['alone', 'all', 'run'] as const) {
      const { log, order } = setup();
      const f = order.pipe('ship', hang);
      const signal = AbortSignal.timeout(30);
      const runs = {
        alone: () => f(1, { signal }),
        all: () => flow<number>().pipe(all({ f, hang }))(1, { signal }),
        run: () => flow<number>().pipe('call', (n, { run }) => Promise.all([run(hang, n), run(f, n)]))(1, { signal }),
      };
      expect((await failure(runs[inside]())).cause).toMatchObject({ name: 'TimeoutError' });
      expect(log, inside).toEqual(undone);
    }
  });

  it('undoes a finished inner flow when the outer one fails', async () => {
    for (const inner of ['pipe', 'all', 'run'] as const) {
      const { log, order } = setup();
      const f = flow<number>('outer');
      const steps = {
        pipe: () => f.pipe(order).pipe(boom),
        all: () => f.pipe(all({ order })).pipe(boom),
        run: () => f.pipe('call', (n, { run }) => run(order, n)).pipe(boom),
      };
      await failure(steps[inner]()(1));
      expect(log, inner).toEqual(undone);
    }
  });

  it('waits for a sibling to undo when another one fails', async () => {
    const { log, order } = setup();
    const f = flow<number>().pipe(all({ order: order.pipe(() => sleep(10_000)), fails: () => sleep(20).then(boom) }));
    expect((await failure(f(1))).path.at(-1)).toBe('fails');
    expect(log).toEqual(undone);
  });

  it('uses the undo of a step instead of the ones inside it', async () => {
    const { log, act, order } = setup();
    await failure(
      flow<number>()
        .pipe(withUndo(order, act('cancel order')))
        .pipe(boom)(1),
    );
    expect(log).toEqual(['reserve', 'charge', 'cancel order']);
  });

  it('also undoes a step that failed, because it may have done its work', async () => {
    const undo = vi.fn();
    await failure(flow<number>().pipe('charge', withUndo(boom, undo))(7));
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({ output: undefined }));
  });

  it('undoes a step that failed at once, when the flow carries on', async () => {
    for (const carryOn of ['asResult', 'catch'] as const) {
      const { log, act } = setup();
      const charge = withUndo(boom, act('refund'));
      const steps: Record<typeof carryOn, Step<number, unknown>> = {
        asResult: asResult(charge),
        catch: (n, { run }) => run(charge, n).catch(() => 'not charged'),
      };
      await flow<number>().also('charge', steps[carryOn]).pipe(act('note'))(1);
      expect(log, carryOn).toEqual(['refund', 'note']);
    }
  });

  it('runs the undos inside a flow that failed halfway, and then the one around it', async () => {
    const { log, act, order } = setup();
    await failure(flow<number>().pipe(withUndo(order.pipe(boom), act('cancel order')))(1));
    expect(log).toEqual([...undone, 'cancel order']);
  });

  it('is named after its step, also inside a step that changes how it runs', async () => {
    const charge = withUndo(boom, boom);
    const paths = async (step: Step<void, unknown>) =>
      (await failure(flow('f').pipe('charge', step)())).undoErrors.map(({ path }) => path.join(' > '));
    expect(await paths(charge)).toEqual(['f > undo charge']);
    expect(await paths(retry(charge, { attempts: 1 }))).toEqual(['f > charge > undo charge']);
    expect(charge.name).toBe('boom');
  });

  it('gives the undo the input, the output and the context', async () => {
    const undo = vi.fn();
    const f = flow<number, { db: string }>()
      .pipe(
        withUndo(
          (n) => `charge ${n}`,
          (input, { output, context }) => {
            expectTypeOf(input).toEqualTypeOf<number>();
            expectTypeOf(output).toEqualTypeOf<string | undefined>();
            undo(input, output, context.db);
          },
        ),
      )
      .pipe(boom);
    await failure(f(7, { context: { db: 'main' } }));
    expect(undo).toHaveBeenCalledExactlyOnceWith(7, 'charge 7', 'main');
  });

  it('keeps a resource open around the steps that need it, and undoes them before closing it', async () => {
    const { log, order } = setup();
    const openLock = () => {
      return { name: 'lock', [Symbol.asyncDispose]: async () => void log.push('unlock') };
    };
    const f = flow<number>().pipe('with lock', async (n, { run }) => {
      await using lock = openLock();
      log.push(lock.name);
      return await run(order.pipe(boom), n);
    });
    await failure(f(1));
    expect(log).toEqual(['lock', ...undone, 'unlock']);
  });

  it('carries on when an undo fails, and reports both errors', async () => {
    const { log, act } = setup();
    const f = flow<number>('order')
      .pipe('reserve', withUndo(act('reserve'), act('release')))
      .pipe(
        'charge',
        withUndo(act('charge'), () => boom()),
      )
      .pipe('ship', () => Promise.reject(new Error('no courier')));
    const error = await failure(f(1));
    expect(log).toEqual(['reserve', 'charge', 'release']);
    expect(error.cause).toMatchObject({ message: 'no courier' });
    expect(error.undoErrors.map(({ path }) => path)).toEqual([['order', 'undo charge']]);
    expect(error.message).toBe('order > ship: no courier; could not undo: order > undo charge: boom');
  });
});

/** Charges, then does `next`. The refund always fails, so the money is still gone. */
const pay = <Out>(next: () => Out) =>
  flow('pay')
    .also(
      'charge',
      withUndo(() => {}, fail('refund failed')),
    )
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
});

describe('a step started with run() is undone, even if its parent did not wait for it', () => {
  it('the loser of a Promise.race', async () => {
    const log: string[] = [];
    const slow = flow('slow').also(
      'hold',
      withUndo(
        () => sleep(50).then(() => log.push('hold')),
        () => log.push('release'),
      ),
    );
    const f = flow('f')
      .pipe('race', (_, { run }) => Promise.race([sleep(5), run(slow, undefined)]))
      .pipe('ship', fail('no courier'));
    await failure(f());
    await sleep(100);
    expect(log).toEqual(['release', 'hold']); // JavaScript can't stop `hold`, but its undo ran
  });
});

describe('a step that did not wait for the ones it started', () => {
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
});

describe('what a failed step had finished is undone, also when the flow carries on', () => {
  /** Holds offers, but the hotel is full. */
  const setup = () => {
    const log: string[] = [];
    const hold = async (offer: string) => {
      if (offer === 'hotel') await sleep(5).then(fail('full'));
      log.push(`hold ${offer}`);
    };
    const release = (offer: string) => log.push(`release ${offer}`);
    return { log, holdOffer: flow<string>('holdOffer').also(withUndo(hold, release)) };
  };
  /** Runs a step, and carries on if it fails. */
  const attempt = <In>(step: Step<In, unknown>) =>
    flow<In>('trip').pipe('try', (input, { run }) => run(step, input).catch(() => 'nothing held'));

  it('by each() and all()', async () => {
    const { log, holdOffer } = setup();
    expect(await attempt(each(holdOffer))(['flight', 'hotel'])).toBe('nothing held');
    expect(log).toEqual(['hold flight', 'release hotel', 'release flight']);

    log.length = 0;
    await attempt<string>(all({ holdOffer, fails: () => sleep(5).then(boom) }))('flight');
    expect(log).toEqual(['hold flight', 'release flight']);
  });

  it('by a step that used run()', async () => {
    const { log, holdOffer } = setup();
    const trip: Step<string, Promise<void>> = async (offer, { run }) => {
      await run(holdOffer, offer);
      boom();
    };
    await attempt(trip)('flight');
    expect(log).toEqual(['hold flight', 'release flight']);
  });

  it('once, and before the steps that ran earlier', async () => {
    const { log, holdOffer } = setup();
    const f = flow<string[]>('trip')
      .also(
        'plan',
        withUndo(
          () => log.push('plan'),
          () => log.push('drop the plan'),
        ),
      )
      .pipe(each(holdOffer));
    await failure(f(['flight', 'hotel']));
    expect(log).toEqual(['plan', 'hold flight', 'release hotel', 'release flight', 'drop the plan']);
  });

  it('and reported if that fails', async () => {
    const f = flow('f').pipe(all({ pay: pay(() => 'paid'), fails: () => sleep(5).then(boom) }));
    expect(undoMessages(await failure(f()))).toEqual(['refund failed']);
  });
});
