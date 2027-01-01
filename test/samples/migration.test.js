import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { samplesOf } from './helpers.js';

const { sample, testThatAllRan } = samplesOf('MIGRATION.md');

describe.concurrent('MIGRATION.md', { timeout: 20_000 }, () => {
  it('coming from version 1', async () => {
    const db = { loadUser: async (id) => ({ name: `user ${id}` }), loadOrders: async () => [1, 2] };
    const now = await sample('interface Services', { db }, 'text');
    assert.equal(now.text, 'user 7: 2 orders');
  });
});

testThatAllRan();
