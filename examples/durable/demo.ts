// Kills the process halfway through a trip, and carries on in a new one: node examples/durable/demo.ts
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { durable } from './durable.ts';
import { sqlite } from './stores.ts';
import { bookTrip } from './trip.ts';
import type { Agency } from './trip.ts';

const [file, crash] = process.argv.slice(2);

if (file) {
  const say = <T>(text: string, answer: T) => (console.log(`  ${text}`), answer);
  const agency: Agency = {
    book: async (what, id) => say(`book the ${what}`, `${what}-${id}`),
    cancel: async (what) => say(`cancel the ${what}`, undefined),
    charge: async () => say('charge the card', undefined),
    refund: async () => say('refund the card', undefined),
    sendTickets: async (id) => {
      if (crash) {
        console.log('  the process dies');
        process.kill(process.pid, 'SIGKILL');
        await new Promise(() => {});
      }
      return say('send the tickets', `TICKETS-${id}`);
    },
  };
  const tickets = await durable(bookTrip, sqlite(file))('trip-7', { id: '7', city: 'Lisbon' }, { context: agency });
  console.log(`  done: ${tickets}`);
} else {
  const folder = mkdtempSync(join(tmpdir(), 'trip-'));
  const start = (...args: string[]) => {
    const node = ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url), join(folder, 'trip.db')];
    return spawnSync(process.execPath, [...node, ...args], { stdio: 'inherit' });
  };
  console.log('First process:');
  start('crash');
  console.log('Second process, same trip:');
  process.exitCode = start().status ?? 1;
  rmSync(folder, { recursive: true });
}
