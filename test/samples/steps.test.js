import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import { CardDeclined, named, near, never, samplesOf, spy, timed } from './helpers.js';

const { sample, inFlow, testThatAllRan } = samplesOf('docs/steps.md');

describe.concurrent('docs/steps.md', { timeout: 20_000 }, () => {
  it('a flow, with ordinary code between its steps', async () => {
    const around = {
      photo: { owner: 'ana' },
      checkSize: spy('checkSize'),
      upload: spy('upload'),
      createLink: spy('createLink'),
      sendLink: spy('sendLink'),
    };
    assert.equal((await sample("flow('publishPhoto'", around, 'file')).file, 'upload');
    assert.deepEqual(around.sendLink.calls, [{ to: 'ana', link: 'createLink' }]);
    around.photo = { isPrivate: true };
    await sample("flow('publishPhoto'", around);
    assert.equal(around.createLink.calls.length, 1);
  });
  it('run, and a time limit for one step', async () => {
    const { ms, error } = await timed(() =>
      inFlow('run(loadRates)', {
        id: '1',
        loadRates: spy('loadRates'),
        loadUser: spy('loadUser'),
        loadOrders: named('loadOrders', never),
      }),
    );
    near(ms, 3000);
    assert.match(error.message, /^f > loadOrders: took longer/);
  });
  it('an error names the whole way', async () => {
    const { sendReport } = await sample(
      "flow('loadAccount'",
      {
        loadUser: spy('loadUser'),
        loadOrders: named('loadOrders', async () => {
          throw new Error('no connection');
        }),
        sendEmail: spy('sendEmail'),
      },
      'sendReport',
    );
    await assert.rejects(sendReport('1'), { message: 'sendReport > loadAccount > loadOrders: no connection' });
  });
  it('context', async () => {
    const { user } = await sample(
      'interface Services',
      { db: { createUser: async (email) => ({ email }) }, sendWelcome: spy('sendWelcome') },
      'user',
    );
    assert.deepEqual(user, { email: 'jane@example.com' });
  });
  it('at once, and a failure cancels the others', async () => {
    const slow = (name) =>
      named(name, async () => {
        await sleep(100);
        return name;
      });
    const { createReport } = await sample(
      "flow('createReport'",
      { loadUser: slow('u'), loadOrders: slow('o'), loadPlan: slow('p'), write: (all) => all },
      'createReport',
    );
    const start = Date.now();
    assert.deepEqual(await createReport('1'), { user: 'u', orders: 'o', plan: 'p' });
    near(Date.now() - start, 100);
    let cancelled = false;
    const broken = await sample(
      "flow('createReport'",
      {
        loadUser: async () => {
          throw new Error('x');
        },
        loadOrders: (id, scope) =>
          never(id, scope).catch((e) => {
            cancelled = true;
            throw e;
          }),
        loadPlan: spy('p'),
        write: spy('w'),
      },
      'createReport',
    );
    await assert.rejects(broken.createReport('1'));
    await sleep(5);
    assert.ok(cancelled);
  });
  it('each, two at a time, in the same order', async () => {
    let busy = 0,
      most = 0;
    const resize = async (n) => {
      most = Math.max(most, ++busy);
      await sleep(40 - n * 5);
      busy--;
      return n;
    };
    assert.deepEqual(
      (await inFlow('each(resize, { concurrency: 2 })', { resize, files: [1, 2, 3, 4, 5] }, {}, 'photos')).photos,
      [1, 2, 3, 4, 5],
    );
    assert.equal(most, 2);
  });
  it('choosing a step, and matching a failure', async () => {
    const { pay } = await sample(
      "flow('pay'",
      {
        chargeCard: async ({ number }) => {
          if (!number) throw new CardDeclined();
          if (number === 'x') throw new Error('bank');
          return 'charged';
        },
        review: spy('review'),
        debit: spy('debit'),
      },
      'pay',
    );
    assert.equal(await pay({ type: 'transfer', amount: 2000 }), 'review');
    assert.equal(await pay({ type: 'transfer', amount: 20 }), 'debit');
    assert.equal(await pay({ type: 'voucher', code: 'A' }), 'used A');
    const { checkout } = await sample("flow('checkout'", { pay, CardDeclined }, 'checkout');
    assert.equal(await checkout({ type: 'card', number: '1' }), 'charged');
    assert.equal(await checkout({ type: 'card' }), 'try another card');
    await assert.rejects(checkout({ type: 'card', number: 'x' }), /bank/);
  });
});

testThatAllRan();
