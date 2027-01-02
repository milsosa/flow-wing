import assert from 'node:assert/strict';
import { createFlow, createRunner, each, FlowError, type Flow } from '@flow-wing/core';
import { describe, it } from 'vitest';
import { plain } from '../samples/from-plain-code/1-plain.ts';
import { wrapped } from '../samples/from-plain-code/2-flow.ts';
import { withSteps } from '../samples/from-plain-code/3-run.ts';
import { withDefaults } from '../samples/from-plain-code/4-defaults.ts';
import { withUndos } from '../samples/from-plain-code/5-undo.ts';
import { passOn, stopWith } from '../samples/from-plain-code/6-signal.ts';
import { logged } from '../samples/from-plain-code/7-runner.ts';
import { threeTimes, type Order, type Services } from '../samples/from-plain-code/services.ts';
import { recorder } from './helpers.ts';

const order: Order = {
  id: 'o1',
  items: [
    { name: 'lamp', price: 30 },
    { name: 'bulb', price: 5 },
  ],
};
class NoCourier extends Error {}

/** A shop that writes down every call. `failures` says how often a service fails before it works. */
const shop = (failures: Partial<Record<keyof Services, number>> = {}) => {
  const calls: string[] = [];
  const call = (name: keyof Services, what: string) => {
    calls.push(`${name} ${what}`);
    const left = failures[name] ?? 0;
    failures[name] = left - 1;
    if (left > 0) throw name === 'shipParcel' ? new NoCourier('no courier') : new Error('busy');
  };
  const services: Services = {
    reserveStock: async (id, items) => call('reserveStock', `${id} ${items.length}`),
    releaseStock: async (id) => call('releaseStock', id),
    chargeCard: async ({ orderId, total }) => call('chargeCard', `${orderId} ${total}`),
    refundCard: async (id) => call('refundCard', id),
    shipParcel: async ({ id }) => call('shipParcel', id),
  };
  return { calls, services };
};

const always = Infinity;
const versions = Object.entries({ plain, wrapped, withSteps, withDefaults, withUndos });
const sameAsBefore = versions.slice(1, 3);

describe.concurrent('docs/from-plain-code.md', () => {
  it.each(versions)('%s: the same call gives the same result', async (name, make) => {
    const { calls, services } = shop({ reserveStock: 2 });
    const placeOrder: (order: Order, options: { id: string }) => Promise<number> = make(services);
    assert.equal(await placeOrder(order, { id: 'run1' }), 35);
    const reserve = name === 'withUndos' ? 'reserveStock run1 > placeOrder > reserveItems 2' : 'reserveStock o1 2';
    assert.deepEqual(calls, [reserve, reserve, reserve, 'chargeCard o1 35', 'shipParcel o1']);
  });

  it.each(sameAsBefore)('%s: a failure leaves the same behind, and its error is the cause', async (_, make) => {
    const before = shop({ shipParcel: always });
    await assert.rejects(plain(before.services)(order), NoCourier);
    const { calls, services } = shop({ shipParcel: always });
    await assert.rejects(
      make(services)(order),
      (error) => error instanceof FlowError && error.cause instanceof NoCourier,
    );
    assert.deepEqual(calls, before.calls);
  });

  it('a step has its name in the error', async () => {
    const { services } = shop({ shipParcel: always });
    await assert.rejects(withSteps(services)(order), { message: 'placeOrder > shipParcel: no courier' });
  });

  it('a step gets its scope as the second argument', async () => {
    let second: object | undefined;
    const findUser = (_: string, options?: object) => void (second = options);
    await createFlow()('f', (_: void, { run }) => run(findUser, 'u1'))();
    assert.ok(second && 'signal' in second);
  });

  it('a step that nobody waits for is cancelled', async () => {
    let signal: AbortSignal | undefined;
    const slow = (_: void, scope: { signal: AbortSignal }) => new Promise(() => void (signal = scope.signal));
    await createFlow()('f', async (_: void, { run }) => void run(slow).catch(() => {}))();
    assert.ok(signal?.aborted);
  });

  it('an old helper around a step multiplies its tries', async () => {
    const { calls, services } = shop({ shipParcel: always });
    const flow = createFlow({ retry: { attempts: 3, delay: 0 } });
    await assert.rejects(flow('f', (_: void, { run }) => threeTimes(() => run(services.shipParcel, order)))());
    assert.equal(calls.length, 9);
  });

  it('a charge is tried once', async () => {
    const { calls, services } = shop({ chargeCard: always });
    await assert.rejects(withDefaults(services)(order));
    assert.equal(calls.filter((call) => call.startsWith('chargeCard')).length, 1);
  });

  it('`shouldRetry` finds an error of your own only in `cause`', async () => {
    const triesWith = async (shouldRetry: (error: FlowError) => boolean) => {
      const { calls, services } = shop({ shipParcel: always });
      const flow = createFlow({ retry: { attempts: 3, delay: 0, shouldRetry } });
      await assert.rejects(flow('f', (_: void, { run }) => run(services.shipParcel, order))());
      return calls.length;
    };
    assert.equal(await triesWith(({ cause }) => !(cause instanceof NoCourier)), 1);
    assert.equal(await triesWith((error) => !(error instanceof NoCourier)), 3);
  });

  it('the wait doubles, unless `backoff` is constant', async () => {
    const waitsWith = async (backoff?: 'constant') => {
      const { services } = shop({ shipParcel: always });
      const waits: number[] = [];
      const flow = createFlow({ retry: { attempts: 4, delay: 2, backoff } });
      const failing = flow('f', (_: void, { run }) => run(services.shipParcel, order));
      const runner = createRunner({ hooks: { onRetry: (_, { delay }) => void waits.push(delay) } });
      await assert.rejects(runner.run(failing));
      return waits;
    };
    const doubled = await waitsWith();
    [2, 4, 8].forEach((most, at) => assert.ok(doubled[at]! >= most / 2 && doubled[at]! <= most));
    assert.deepEqual(await waitsWith('constant'), [2, 2, 2]);
  });

  it('the undo of the step that failed runs too, with the retries of `createFlow`', async () => {
    const { calls, services } = shop({ chargeCard: always, refundCard: 2 });
    await assert.rejects(withUndos(services)(order, { id: 'run1' }), /busy/);
    const refund = 'refundCard run1 > placeOrder > payOrder';
    assert.deepEqual(calls.slice(1), [
      'chargeCard o1 35',
      refund,
      refund,
      refund,
      'releaseStock run1 > placeOrder > reserveItems',
    ]);
  });

  it('undoes the charge and the reservation if shipping fails', async () => {
    const { calls, services } = shop({ shipParcel: always });
    await assert.rejects(withUndos(services)(order, { id: 'run1' }), /no courier/);
    assert.deepEqual(calls.slice(-2), [
      'refundCard run1 > placeOrder > payOrder',
      'releaseStock run1 > placeOrder > reserveItems',
    ]);
  });

  it('two orders in one flow have ids of their own', async () => {
    const { calls, services } = shop();
    await createFlow()('all', (_: void, { run }) => run(each(withUndos(services)), [order, order]))();
    const reserved = calls.filter((call) => call.startsWith('reserveStock'));
    assert.equal(new Set(reserved).size, 2);
  });

  it.each(['chargeCard', 'shipParcel'] as const)(
    'the same order twice: if %s fails the second time, the first order keeps its stock and its charge',
    async (failing) => {
      const stock = new Set<string>();
      const charges = new Set<string | undefined>();
      const failures: Partial<Record<keyof Services, number>> = {};
      const { services } = shop(failures);
      const placeOrder = withUndos({
        ...services,
        reserveStock: async (id) => void stock.add(id),
        releaseStock: async (id) => void stock.delete(id),
        // The charge arrives even when its answer is an error, which is why its undo runs too.
        chargeCard: (payment) => (charges.add(payment.id), services.chargeCard(payment)),
        refundCard: async (id) => void charges.delete(id),
      });
      await placeOrder(order);
      const first = { stock: [...stock], charges: [...charges] };
      assert.equal(first.stock.length + first.charges.length, 2);
      failures[failing] = always;
      await assert.rejects(placeOrder(order));
      assert.deepEqual({ stock: [...stock], charges: [...charges] }, first);
    },
  );

  it('passes the signal on, and stops with the request', async () => {
    const { services } = shop();
    let signal: AbortSignal | undefined;
    services.reserveStock = (_, __, given) =>
      new Promise((_, reject) => {
        signal = given;
        given?.addEventListener('abort', () => reject(given.reason));
      });
    const placeOrder: Flow<Order, number> = createFlow()('placeOrder', async (order: Order, { run }) => {
      await run(passOn(services), order);
      return 0;
    });
    const request = new AbortController();
    const running = stopWith(placeOrder, order, request);
    request.abort(new Error('left'));
    await assert.rejects(running, /left/);
    assert.ok(signal?.aborted);
  });

  it('logs every step', async () => {
    const shown = recorder();
    await logged(withUndos(shop().services), order, new AbortController(), shown);
    const steps = ['reserveItems', 'payOrder', 'shipParcel'];
    steps.forEach((step, at) => assert.match(shown.lines[at] ?? '', new RegExp(`placeOrder > ${step}`)));
    assert.equal(shown.lines.length, 4);
  });
});
