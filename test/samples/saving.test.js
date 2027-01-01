import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import * as wing from '../../src/index.ts';
import { named, samplesOf, spy } from './helpers.js';

const { sample, testThatAllRan } = samplesOf('docs/saving.md');

describe.concurrent('docs/saving.md', { timeout: 20_000 }, () => {
  it('one line for DBOS, and its names', async () => {
    const names = [];
    const placeOrder = wing.flow('pay', async (_, { run }) => {
      await run(named('charge'));
      await run(named('charge'));
    });
    await sample('DBOS.runStep', {
      placeOrder,
      order: {},
      context: {},
      DBOS: {
        runStep: (work, { name }) => {
          names.push(name);
          return work();
        },
      },
    });
    assert.deepEqual(names, ['pay > charge', 'pay > charge #2']);
  });
  it('waiting for days', async () => {
    const waits = [],
      reminder = spy('sendReminder');
    const { invoice } = await sample(
      'const DAY',
      { sendInvoice: spy('sendInvoice'), sendReminder: reminder, isPaid: async ({ paid }) => paid },
      'invoice',
    );
    const context = { sleep: async (...given) => void waits.push(given) };
    await invoice({ paid: true }, { context });
    await invoice({ paid: false }, { context });
    assert.deepEqual(waits[0], ['before the reminder', 259200000]);
    assert.equal(reminder.calls.length, 1);
  });
});

// Tested in test/cloudflare.test.ts, because it needs what the platform has
testThatAllRan(['cloudflare(step)']);
