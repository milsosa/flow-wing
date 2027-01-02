import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createFlow, flow, type FlowScope, type Plugin } from '@flow-wing/core';
import { describe, it } from 'vitest';
import { limitAndCache } from '../samples/extending/limit-and-cache.ts';
import { lockAccounts } from '../samples/extending/lock.ts';
import { offerRefund } from '../samples/extending/meta.ts';
import { importCustomer } from '../samples/extending/with-context.ts';
import { locks } from '../../packages/core/test/standalone-plugins.ts';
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

  it('facts about a flow, for a list of tools', async () => {
    const registerTool = spy<Parameters<Parameters<typeof offerRefund>[0]['registerTool']>, void>(() => {});
    offerRefund({ registerTool }, { string: () => ({}) }, ({ orderId }) => `refunded ${orderId}`);
    const [name, options, call] = registerTool.calls[0]!;
    assert.deepEqual(
      [name, options.description, options.annotations],
      ['refund', 'Refunds an order', { destructiveHint: true }],
    );
    const { signal } = new AbortController();
    assert.deepEqual(await call({ orderId: 'o1' }, { signal }), { content: [{ type: 'text', text: 'refunded o1' }] });
  });

  it('the plain flow ignores the options of plugins, unless the flow around it has them', async () => {
    let taken = 0;
    const lock: Plugin<string> = { run: (_, step) => (taken++, step.execute()) };
    const plugins = { lock };
    const plain = flow('plain', (_: void, { run }: FlowScope<unknown, typeof plugins>) =>
      run(function withdraw() {}, undefined, { lock: 'a' }),
    );
    await plain();
    assert.equal(taken, 0);
    await createFlow({ plugins })('outer', (_: void, { run }) => run(plain))();
    assert.equal(taken, 1);
  });

  it('plugins with a context', async () => {
    const save = spy<[customer: string], void>(() => {});
    await importCustomer('1', { context: { db: { save } } });
    assert.deepEqual(save.calls, [['customer 1']]);
  });
});
