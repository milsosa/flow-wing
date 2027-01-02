// The shop that the page "After a crash" shows, without the lines that only record it. record.ts starts it, kills it in the middle of an
// order, and starts it again.

import { DatabaseSync } from 'node:sqlite';
import { createFlow, createRunner, logTo, withUndo } from '@flow-wing/core';
import { recordTo } from '../../src/browser/flow-events.js'; // only to record
import { saveIn } from './save.ts';
import { chargeCard, refundCard, releaseStock, reserveStock, shipParcel, type Order } from './services.ts';

const db = new DatabaseSync(process.argv[2]!);
const openOrders = () => db.prepare('SELECT id FROM orders WHERE done = 0').all() as unknown as Order[];
const close = ({ id }: Order) => void db.prepare('UPDATE orders SET done = 1 WHERE id = ?').run(id);
const tell = recordTo((event: object) => void process.send!(event), () => 0); // only to record

const flow = createFlow({ timeout: 2000 });

const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  await run(withUndo(reserveStock, releaseStock), order);
  await run(withUndo(chargeCard, refundCard), order);
  await run(shipParcel, order);
});

const runner = createRunner({
  hooks: [logTo(console), tell],
  journal: (id) => saveIn(db, id), // what each step did is saved, see save.ts
});

// When the app starts, it carries on with the orders that are still open
for (const order of openOrders()) {
  await runner.run(placeOrder, order, { id: order.id }).catch(() => {}); // the log has the reason
  close(order);
}
