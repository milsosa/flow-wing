import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { talkToApp } from '../../shared/serve-app.ts';
import { testPlatform } from '../../shared/tests.ts';

const url = new URL(process.env.POSTGRES_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/postgres');

testPlatform(
  'DBOS',
  async () => {
    // A new database each time
    const admin = new pg.Client({ connectionString: url.href });
    await admin.connect();
    const name = `playground_${Date.now()}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const database = new URL(url);
    database.pathname = name;
    return {
      ...(await talkToApp(fileURLToPath(new URL('app.ts', import.meta.url)), { DATABASE: database.href })),
      async close() {
        await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
        await admin.end();
      },
    };
  },
  {
    limits: {
      // DBOS compares the name and the place of each step
      'not reached': 'carries on',
      'a done step renamed': 'undoes it all',
      'moved into a flow': 'undoes it all',
      'while a run is open': 'stops',
      'trip, killed after ship': /^(ends with .*was recorded when|right$)/,
      'by the platform': 'never undoes reserve, charge', // it refuses the undos too, so cancel with the signal
    },
    // The steps of two flows at once usually come back in another order after a crash, and DBOS stops the run then. How it ends
    // depends on how fast each step is, so only one of these is tested. That one is stopped, or now and then it carries on
    skip: [/^trip, killed (?!after ship)/, /^trip that fails at breakfast, killed/],
  },
);
