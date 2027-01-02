import assert from 'node:assert/strict';
import { flow, named, withUndo, type JournalStep, type Scope } from '@flow-wing/core';
import { describe, it, vi } from 'vitest';
import { OrderWorkflow } from '../samples/saving/cloudflare.ts';
import { runOnDbos } from '../samples/saving/dbos.ts';
import { runEncrypted } from '../samples/saving/encrypt.ts';
import { waitForDays } from '../samples/saving/wait-for-days.ts';
import { spy } from './helpers.ts';

// Cloudflare's own module only exists there. What the adapter does with it is tested in packages/cloudflare/test/cloudflare.test.ts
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
    assert.equal(await workflow.run({ payload: 1, instanceId: 'order-1' }, { do: save }), 'order 1');
    assert.deepEqual(names, ['placeOrder > saveOrder']);
  });

  it('the same idempotency key after a crash between the work and the save', async () => {
    const keys: string[] = [];
    const workflow = new OrderWorkflow(undefined, {
      DB: {
        save: (order, key) => {
          keys.push(key);
          return `order ${order}`;
        },
      },
    });
    const workDone = Promise.withResolvers<void>();
    const crashAfterWork = async (_: string, work: () => Promise<unknown>) => {
      await work();
      workDone.resolve();
      return new Promise<never>(() => {});
    };
    const event = { payload: 42, instanceId: 'order-42' };
    // The process dies after the work and before the platform saves it, so `do` never resolves.
    void workflow.run(event, { do: crashAfterWork });
    await workDone.promise;
    await workflow.run(event, { do: <T>(_: string, work: () => Promise<T>) => work() });
    assert.deepEqual(keys, ['order-42 > placeOrder > saveOrder', 'order-42 > placeOrder > saveOrder']);
  });

  it('one line for DBOS, and its names', async () => {
    const { names, save } = platform();
    const keys: string[] = [];
    const charge = (_: number, { idempotencyKey }: Scope) => void keys.push(idempotencyKey);
    const placeOrder = flow('placeOrder', async (order: number, { run }) => {
      await run(charge, order);
      await run(charge, order);
    });
    await runOnDbos(placeOrder, 1, {}, { workflowID: 'order-1', runStep: (work, { name }) => save(name, work) });
    assert.deepEqual(names, ['placeOrder > charge', 'placeOrder > charge #2']);
    assert.deepEqual(keys, ['order-1 > placeOrder > charge', 'order-1 > placeOrder > charge #2']);
    await assert.rejects(
      runOnDbos(placeOrder, 1, {}, { workflowID: undefined, runStep: (work, { name }) => save(name, work) }),
      /expected a DBOS workflow/,
    );
  });

  it('after a crash, steps inside a saved step are not undone, and those inside a flow are', async () => {
    const undone: string[] = [];
    const reserve = withUndo(named('reserve', String), (from) => void undone.push(from));
    const reserveInFlow = flow('reserveInFlow', (_: void, { run }) => run(reserve, 'flow'));
    const placeOrder = flow('placeOrder', async (_: void, { run }) => {
      await run(reserveInFlow);
      await run(function reserveInStep() {
        return run(reserve, 'step');
      });
      await run(function ship() {
        throw new Error('refused');
      });
    });

    const saved = new Map<string, unknown>();
    const save = async ({ name }: JournalStep, work: () => Promise<unknown>) => {
      if (!saved.has(name)) saved.set(name, await work());
      return saved.get(name);
    };
    const shipping = Promise.withResolvers<void>();
    const crashWhileShipping = (step: JournalStep, work: () => Promise<unknown>) => {
      if (step.name !== 'placeOrder > ship') return save(step, work);
      shipping.resolve();
      return new Promise<never>(() => {});
    };
    void placeOrder(undefined, { journal: { id: 'order-1', record: crashWhileShipping } });
    await shipping.promise;
    await assert.rejects(placeOrder(undefined, { journal: { id: 'order-1', record: save } }), /refused/);
    assert.deepEqual(undone, ['flow']);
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
    let idempotencyKey: string | undefined;
    const placeOrder = flow('placeOrder', async (_: number, { run }) => {
      shown.push(
        await run(function load(_: undefined, scope: Scope) {
          idempotencyKey = scope.idempotencyKey;
          return loadCard();
        }),
      );
    });
    await runEncrypted(placeOrder, 1, {}, { instanceId: 'order-1' }, step, key);
    await runEncrypted(placeOrder, 1, {}, { instanceId: 'order-1' }, step, key); // as after a crash
    assert.deepEqual(shown, ['card 4242', 'card 4242']);
    assert.equal(loadCard.calls.length, 1);
    assert.equal(idempotencyKey, 'order-1 > placeOrder > load');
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
