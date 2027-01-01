import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import { limitAndCache } from '../../docs/samples/extending/limit-and-cache.ts';
import { lockAccounts } from '../../docs/samples/extending/lock.ts';
import { importCustomer } from '../../docs/samples/extending/with-context.ts';
import { locks } from '../standalone-plugins.ts';
import { spy } from './helpers.ts';

describe.concurrent('docs/extending.md', () => {
  it('the limit and the cache', async () => {
    const loadCustomer = spy(({ customerId }: { customerId: string }) => customerId);
    const loadOrder = (id: string) => ({ customerId: id.slice(0, 1) });
    const invoice = limitAndCache({ loadOrder, loadCustomer, sendInvoice: () => {} });
    await invoice('a1');
    await invoice('a2');
    assert.equal(loadCustomer.calls.length, 1);
    const start = Date.now();
    await Promise.all(['b', 'c', 'd', 'e', 'f', 'g'].map((id) => invoice(id)));
    assert.ok(Date.now() - start >= 490, `${Date.now() - start} ms`);
  });

  it('a lock for each item', async () => {
    const busy = new Map<string, number>();
    let most = 0;
    let together = 0;
    const withdraw = async ({ account }: { account: string }) => {
      const add = (n: number) => busy.set(account, (busy.get(account) ?? 0) + n);
      add(1);
      most = Math.max(most, ...busy.values());
      together = Math.max(
        together,
        [...busy.values()].reduce((sum, n) => sum + n, 0),
      );
      await sleep(10);
      add(-1);
    };
    await lockAccounts(locks(), withdraw)([{ account: 'a' }, { account: 'a' }, { account: 'b' }]);
    assert.deepEqual([most, together], [1, 2]);
  });

  it('plugins with a context', async () => {
    const save = spy<[customer: string], void>(() => {});
    await importCustomer('1', { context: { db: { save } } });
    assert.deepEqual(save.calls, [['customer 1']]);
  });
});
