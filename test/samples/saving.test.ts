import assert from 'node:assert/strict';
import { flow } from 'flow-wing';
import { describe, it, vi } from 'vitest';
import { OrderWorkflow } from '../../docs/samples/saving/cloudflare.ts';
import { runOnDbos } from '../../docs/samples/saving/dbos.ts';
import { runEncrypted } from '../../docs/samples/saving/encrypt.ts';
import { waitForDays } from '../../docs/samples/saving/wait-for-days.ts';
import { spy } from './helpers.ts';

// Cloudflare's own module only exists there. What the adapter does with it is tested in test/cloudflare.test.ts
vi.mock('cloudflare:workflows', () => ({ NonRetryableError: class extends Error {} }));

/** Stands for a platform that saves steps, and keeps their names. */
const platform = () => {
  const names: string[] = [];
  const save = <T>(name: string, work: () => Promise<T>) => {
    names.push(name);
    return work();
  };
  return { names, save };
};

describe.concurrent('docs/saving.md', () => {
  it('Cloudflare', async () => {
    const { names, save } = platform();
    const workflow = new OrderWorkflow(undefined, { DB: { save: (order) => `order ${order}` } });
    assert.equal(await workflow.run({ payload: 1 }, { do: save }), 'order 1');
    assert.deepEqual(names, ['placeOrder > saveOrder']);
  });

  it('one line for DBOS, and its names', async () => {
    const { names, save } = platform();
    const charge = () => {};
    const placeOrder = flow('placeOrder', async (order: number, { run }) => {
      await run(charge, order);
      await run(charge, order);
    });
    await runOnDbos(placeOrder, 1, {}, { runStep: (work, { name }) => save(name, work) });
    assert.deepEqual(names, ['placeOrder > charge', 'placeOrder > charge #2']);
  });

  it('encrypting what is saved, which still comes back', async () => {
    const saved = new Map<string, unknown>();
    const step = {
      async do(name: string, work: () => Promise<unknown>) {
        if (!saved.has(name)) saved.set(name, await work());
        return saved.get(name);
      },
    };
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const loadCard = spy(() => 'card 4242');
    const shown: string[] = [];
    const placeOrder = flow('placeOrder', async (_: number, { run }) => {
      shown.push(
        await run(function load() {
          return loadCard();
        }),
      );
    });
    await runEncrypted(placeOrder, 1, {}, step, key);
    await runEncrypted(placeOrder, 1, {}, step, key); // as after a crash
    assert.deepEqual(shown, ['card 4242', 'card 4242']);
    assert.equal(loadCard.calls.length, 1);
    assert.ok(!JSON.stringify([...saved]).includes('4242'));
  });

  it('waiting for days', async () => {
    const sleep = spy<[name: string, ms: number], Promise<void>>(async () => {});
    const sendReminder = spy(() => {});
    const invoice = waitForDays(() => {}, sendReminder);
    await invoice({ paid: true }, { context: { sleep } });
    assert.equal(sendReminder.calls.length, 0);
    await invoice({ paid: false }, { context: { sleep } });
    assert.equal(sendReminder.calls.length, 1);
    assert.deepEqual(sleep.calls[0], ['before the reminder', 259_200_000]);
  });
});
