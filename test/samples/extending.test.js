import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import * as wing from '../../src/index.ts';
import { locks } from '../standalone-plugins.ts';
import { samplesOf, spy } from './helpers.js';

const { sample, testThatAllRan } = samplesOf('docs/extending.md');

describe.concurrent('docs/extending.md', { timeout: 20_000 }, () => {
  const written = () => sample('export const callsPerSecond', {}, 'callsPerSecond', 'limits', 'caching');
  it('the limit and the cache', async () => {
    const own = await written();
    const loads = spy('loadCustomer', ({ customerId }) => ({ customerId }));
    const { invoice } = await sample(
      "flow('invoice'",
      {
        ...own,
        loadOrder: async (id) => ({ customerId: id[0] }),
        loadCustomer: loads,
        sendInvoice: async ({ customer }) => customer,
      },
      'invoice',
    );
    await invoice('a1');
    await invoice('a2');
    assert.equal(loads.calls.length, 1);
    const start = Date.now();
    await Promise.all(['b', 'c', 'd', 'e', 'f', 'g'].map((id) => invoice(id)));
    assert.ok(Date.now() - start >= 490, `${Date.now() - start} ms`);
  });
  it('a lock for each item', async () => {
    const flow = wing.createFlow({ plugins: { lock: locks() } });
    const busy = {};
    let most = 0,
      together = 0,
      atOnce = 0;
    const withdraw = async ({ account }) => {
      busy[account] = (busy[account] ?? 0) + 1;
      most = Math.max(most, busy[account]);
      together = Math.max(together, ++atOnce);
      await sleep(10);
      atOnce--;
      busy[account]--;
    };
    const { withdrawAll } = await sample("flow('withdrawAll'", { flow, withdraw }, 'withdrawAll');
    await withdrawAll([{ account: 'a' }, { account: 'a' }, { account: 'b' }]);
    assert.deepEqual([most, together], [1, 2]);
  });
  it('plugins with a context', async () => {
    const own = await written();
    const saved = [];
    const { importCustomer } = await sample(
      "flow('importCustomer'",
      {
        ...own,
        customerServiceLimit: own.callsPerSecond(10),
        fetchCustomer: async (id) => id,
        saveCustomer: async (customer, { context }) => context.db.push(customer),
      },
      'importCustomer',
    );
    await importCustomer('1', { context: { db: saved } });
    assert.deepEqual(saved, ['1']);
  });
});

testThatAllRan();
