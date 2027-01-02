import assert from 'node:assert/strict';
import { it } from 'vitest';
import { summarize } from '../samples/migration/now.ts';

it('docs/migration.md: the flow in @flow-wing/core', async () => {
  const db = { loadUser: async (id: number) => ({ name: `user ${id}` }), loadOrders: async () => ['tea', 'cups'] };
  assert.equal(await summarize(db), 'user 7: 2 orders');
});
