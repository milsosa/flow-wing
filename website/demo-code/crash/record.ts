// Kills a real process in the middle of an order, starts it again, and writes what happened to crash.json for the page.
// npm run record-crash
import { deepEqual } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { placeEvents } from '../../src/browser/flow-events.js';
import { flows } from '../../src/browser/flows/crash.js';

const TIMES: Record<string, number> = {
  'stock/reserve': 250,
  'stock/release': 150,
  'payments/charge': 400,
  'payments/refund': 250,
  'courier/ship': 500,
};

/** When each row was read back after the restart: that is when flow-wing says that a step was saved. */
const withReads = (
  saved: { at: number; name: string; result: string }[],
  events: { on?: string; t?: number; path?: string[] }[],
) =>
  saved.map((row) => ({
    ...row,
    read: events.find(({ on, path }) => on === 'saved' && path!.join(' > ') === row.name)?.t,
  }));

async function record(refuses: boolean) {
  const events: object[] = [];
  const log: { at: number; text: string; command?: true }[] = [];
  const world = { reserved: new Set<string>(), charges: 0, refunds: 0, parcels: new Set<string>() };
  let start = performance.now();
  const now = () => Math.round(performance.now() - start);
  let tries = 0;
  let shipping = () => {};

  const services = createServer(async (request, response) => {
    const path = request.url!.slice(1);
    const id = await text(request);
    const cut = once(response, 'close').then(() => 'cut off');
    if (path === 'courier/ship' && ++tries === 1) shipping();
    if ((await Promise.race([cut, sleep(TIMES[path])])) === 'cut off') return;
    if (path === 'courier/ship' && refuses) return void response.writeHead(422).end('address unknown');
    if (path === 'stock/reserve') world.reserved.add(id);
    if (path === 'stock/release') world.reserved.delete(id);
    if (path === 'payments/charge') world.charges++;
    if (path === 'payments/refund') world.refunds++;
    if (path === 'courier/ship') world.parcels.add(id);
    response.end();
  });
  await once(services.listen(0, 'localhost'), 'listening');
  const file = join(mkdtempSync(join(tmpdir(), 'shop-')), 'shop.db');
  const db = new DatabaseSync(file); // WAL: watching the table must not get in the way of the shop
  db.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE orders (id TEXT, done INTEGER); INSERT INTO orders VALUES ('1042', 0)",
  );
  db.close();

  // What is in the table of save.ts, and when each row got there
  const saved: { at: number; name: string; result: string }[] = [];
  const watchTable = setInterval(() => {
    const reader = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
    const exists = reader.prepare("SELECT 1 FROM sqlite_master WHERE name = 'steps'").get();
    const rows = (exists ? reader.prepare('SELECT name, result FROM steps ORDER BY rowid').all() : []) as {
      name: string;
      result: string;
    }[];
    saved.push(...rows.slice(saved.length).map((row) => ({ at: now(), ...row })));
    reader.close();
  }, 5);

  const startShop = () => {
    const shop = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('shop.ts', import.meta.url)), file], {
      env: { ...process.env, SERVICES: `http://localhost:${(services.address() as AddressInfo).port}` },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    for (const out of [shop.stdout!, shop.stderr!])
      out.on('data', (data) => {
        for (const line of String(data).trimEnd().split('\n')) log.push({ at: now(), text: line });
      });
    shop.on('message', (event: object) => void events.push({ ...event, t: now() }));
    log.push({ at: now(), text: 'node shop.ts', command: true });
    return shop;
  };
  const isShipping = new Promise<void>((resolve) => (shipping = resolve));
  start = performance.now();
  const first = startShop();
  await isShipping;
  await sleep(200);
  first.kill('SIGKILL');
  const [, signal] = await once(first, 'exit');
  const killedAt = now();
  if (signal !== 'SIGKILL') throw new Error('it was not killed');
  log.push({ at: killedAt, text: 'Killed' });
  events.push({ on: 'crash', t: killedAt });
  await sleep(500);
  events.push({ on: 'restart', t: now() });
  const second = startShop();
  await once(second, 'close');
  await sleep(20); // for the last row
  clearInterval(watchTable);
  services.close();
  // What the page says under the run has to be what the services saw
  deepEqual(
    [world.charges, world.refunds, world.parcels.size, world.reserved.size],
    refuses ? [1, 1, 0, 0] : [1, 0, 1, 1],
  );
  const ending = refuses
    ? 'The customer gets the money back, and nothing stays reserved.'
    : 'The customer pays once and gets one parcel.';
  return {
    saved: withReads(saved, events),
    events: placeEvents(events, flows[0]),
    log,
    outcome: [{ at: now(), text: ending }],
  };
}

const crashes = { ships: await record(false), refused: await record(true) };
writeFileSync(process.argv[2]!, JSON.stringify(crashes));
