import { setTimeout as sleepUntil } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { all, flow, retry, timeout } from '../src/index.ts';
import { durable } from '../examples/durable/durable.ts';
import { inMemory } from '../examples/durable/stores.ts';
import type { Locks } from '../src/index.ts';
import { failure, sleep } from './helpers.ts';

interface Withdrawal {
  readonly account: string;
  readonly amount: number;
}
const byAccount = ({ account }: Withdrawal) => `account:${account}`;

/** Reads the balance, thinks, and writes it back, which only works one at a time. */
function bank() {
  const balances = new Map([
    ['john', 100],
    ['jane', 100],
  ]);
  let busy = 0;
  const seen = { mostAtOnce: 0 };
  const change = async (account: string, amount: number) => {
    seen.mostAtOnce = Math.max(seen.mostAtOnce, ++busy);
    const balance = balances.get(account)!;
    await sleep(10);
    balances.set(account, balance + amount);
    busy--;
  };
  return {
    balances,
    seen,
    withdraw: ({ account, amount }: Withdrawal) => change(account, -amount),
    putBack: ({ account, amount }: Withdrawal) => change(account, amount),
  };
}

describe('lock', () => {
  it('loses money without a lock', async () => {
    const { withdraw, balances } = bank();
    const pay = flow<Withdrawal>('pay').also(withdraw);
    await Promise.all([pay({ account: 'john', amount: 10 }), pay({ account: 'john', amount: 20 })]);
    expect(balances.get('john')).not.toBe(70);
  });

  it('runs the steps with the same name one at a time, and others together', async () => {
    const { withdraw, balances, seen } = bank();
    const pay = flow<Withdrawal>('pay').also(withdraw, { lock: byAccount });
    await Promise.all(['john', 'john', 'john', 'jane', 'jane'].map((account) => pay({ account, amount: 10 })));
    expect(Object.fromEntries(balances)).toEqual({ john: 70, jane: 80 });
    expect(seen.mostAtOnce).toBe(2);
  });

  it('undoes a step under the same lock', async () => {
    const { withdraw, putBack, balances, seen } = bank();
    const pay = flow<Withdrawal>('pay')
      .also(withdraw, { lock: byAccount, undo: putBack })
      .also(({ amount }) => {
        if (amount === 20) throw new Error('shop closed');
      });
    await Promise.allSettled([20, 20, 5, 5].map((amount) => pay({ account: 'john', amount })));
    expect(balances.get('john')).toBe(90);
    expect(seen.mostAtOnce).toBe(1);
  });

  it('keeps the lock while a step that timed out is still working, and tells the caller at once', async () => {
    let busy = 0;
    let overlapped = false;
    const slowFirst = async (ms: number) => {
      overlapped ||= ++busy > 1;
      await sleep(ms);
      busy--;
    };
    const work = flow<number>('work').also(timeout(slowFirst, 20), { lock: () => 'one' });
    const start = performance.now();
    const first = failure(work(80)).then(() => performance.now() - start);
    const second = work(1);
    expect(await first).toBeLessThan(60);
    await second;
    expect(overlapped).toBe(false);
  });

  it('stops waiting when the run is cancelled, and the next in line still gets its turn', async () => {
    const order: string[] = [];
    const work = flow<string>('work').also(
      async (name) => {
        order.push(name);
        await sleep(20);
      },
      { lock: () => 'one' },
    );
    const cancel = new AbortController();
    const first = work('first');
    const second = failure(work('second', { signal: cancel.signal }));
    const third = work('third');
    await sleep(5);
    cancel.abort(new Error('not needed'));
    expect((await second).message).toContain('not needed');
    await Promise.all([first, third]);
    expect(order).toEqual(['first', 'third']);
  });

  it('fails instead of waiting forever for a lock that a step around it holds', async () => {
    const inner = flow<number>('inner').also(() => {}, { lock: () => 'one' });
    const outer = flow<number>('outer').also(inner, { lock: () => 'one' });
    expect((await failure(outer(1))).message).toContain('already held');
  });

  it('cancels the step when the lock is lost', async () => {
    const lost = new AbortController();
    const locks: Locks = { request: (name, _, work) => work({ name, signal: lost.signal }) };
    const work = flow('work').pipe((_, { signal }) => sleepUntil(1000, undefined, { signal }), { lock: () => 'one' });
    const running = failure(work(undefined, { locks }));
    await sleep(5);
    lost.abort(new Error('lost the connection'));
    expect((await running).message).toContain('lost the connection');
  });

  it('works inside all and retry', async () => {
    let tries = 0;
    const flaky = () => {
      if (++tries < 3) throw new Error('busy');
      return 'ok';
    };
    const work = flow('work').pipe(
      all({ a: flow('a').pipe(retry(flaky, { attempts: 3 }), { lock: () => 'one' }), b: () => 'b' }),
    );
    expect(await work()).toEqual({ a: 'ok', b: 'b' });
  });
});

interface Order {
  readonly id: string;
}

describe('idempotency', () => {
  /** The simple idea: remember what each step answered, by key. */
  const once =
    <Out>(step: (order: Order) => Promise<Out>, saved: Map<string, Out>) =>
    async (order: Order) => {
      if (!saved.has(order.id)) saved.set(order.id, await step(order));
      return saved.get(order.id)!;
    };

  const shop = () => {
    const calls: string[] = [];
    let closed = true;
    return {
      calls,
      open: () => (closed = false),
      charge: async () => (calls.push('charge'), 'paid'),
      refund: async () => void calls.push('refund'),
      ship: async () => {
        if (closed) throw new Error('closed');
        calls.push('ship');
      },
    };
  };

  it('ships for free when saved answers per step meet an undo', async () => {
    const { calls, open, charge, refund, ship } = shop();
    const place = flow<Order>('place').also(once(charge, new Map()), { undo: refund }).also(ship);
    await failure(place({ id: '1' }));
    open();
    await place({ id: '1' });
    expect(calls).toEqual(['charge', 'refund', 'ship']); // the refunded charge counts as done
  });

  it('charges once for a whole run with an id, under a lock, when the message is delivered twice at once', async () => {
    for (const lock of [undefined, ({ id }: Order) => `order:${id}`]) {
      const { calls, open, charge, refund, ship } = shop();
      open();
      const place = flow<Order>('place').also(charge, { undo: refund }).also(ship);
      const placeOnce = durable(place, inMemory());
      const onMessage = flow<Order>('onMessage').pipe(
        'place',
        (order) => placeOnce(order.id, order, { context: undefined }),
        {
          ...(lock && { lock }),
        },
      );
      await Promise.all([onMessage({ id: '1' }), onMessage({ id: '1' })]);
      expect(calls.filter((call) => call === 'charge')).toHaveLength(lock ? 1 : 2);
    }
  });
});
