import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import * as wing from '../../src/index.ts';
import { log, named, never, read, samplesOf } from './helpers.js';

const { sample, testThatAllRan } = samplesOf('README.md');

describe.concurrent('README.md', { timeout: 20_000 }, () => {
  it('set once, and two steps that differ', async () => {
    const shown = log();
    const tries = { loadCustomer: 0, sendEmail: 0 };
    const around = {
      console: shown,
      loadCustomer: named('loadCustomer', async () => {
        if (++tries.loadCustomer === 1) throw new Error('busy');
        return { email: 'jane@example.com' };
      }),
      createPdf: named('createPdf', async () => {
        await sleep(2100);
        return 'pdf';
      }), // more than the 2 seconds of the others
      sendEmail: named('sendEmail', async () => {
        tries.sendEmail++;
        throw new Error('refused');
      }),
    };
    const { sendInvoice } = await sample('{ timeout: 10_000 }); // needs more time', around, 'sendInvoice');
    await assert.rejects(sendInvoice({}), { message: 'sendInvoice > sendEmail: refused' });
    assert.deepEqual(tries, { loadCustomer: 2, sendEmail: 1 });
    assert.equal(shown.lines.length, 4);
  });
  it('the example to try prints what the text shows', async () => {
    const shown = log();
    await sample('const loadLogo', { console: shown, sleep });
    const printed = (line) => line.replace(/\(\d+ ms\)/, '(… ms)');
    const text = read('README.md').match(/```\n(ok .*?)\n```/s)[1];
    assert.deepEqual(shown.lines.map(printed), text.split('\n').map(printed));
  });
  it('holding a trip, and calling a flow', async () => {
    const around = (full) => ({
      signal: undefined,
      listAirlines: async () => ['a', 'slow', 'b'],
      askAirline: async (from, scope) => (from === 'slow' ? never(0, scope) : { from, price: from === 'a' ? 2 : 1 }),
      pickCheapest: (answers) =>
        answers
          .filter(({ ok }) => ok)
          .map(({ value }) => value)
          .sort((a, b) => a.price - b.price)[0],
      askHotels: async () => ({ from: 'hotel' }),
      held: new Set(),
      hold: async ({ from }) => {
        if (full && from === 'hotel') throw new Error('full');
        held.add(from);
      },
      release: async ({ from }) => void held.delete(from),
    });
    const held = new Set();
    const { offers } = await sample("flow('findFlight'", around(false), 'offers');
    assert.deepEqual(
      offers.map(({ from }) => from),
      ['b', 'hotel'],
    );
    held.clear();
    await assert.rejects(sample("flow('findFlight'", around(true)), /holdTrip > each > \[1\]: full/);
    assert.equal(held.size, 0);
    const signup = wing.flow('signup', async (email, { context }) => ({ email, db: context.db }));
    const { user } = await sample("await signup('jane@example.com'", { signup, db: 1, console: log() }, 'user');
    assert.deepEqual(user, { email: 'jane@example.com', db: 1 });
  });
});

testThatAllRan();
