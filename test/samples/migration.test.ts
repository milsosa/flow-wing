import assert from 'node:assert/strict';
import { it } from 'vitest';
import { summarize } from '../../docs/samples/migration/now.ts';

it('MIGRATION.md: the flow in version 3', async () => {
  const db = { loadUser: async (id: number) => ({ name: `user ${id}` }), loadOrders: async () => ['tea', 'cups'] };
  assert.equal(await summarize(db), 'user 7: 2 orders');
});
