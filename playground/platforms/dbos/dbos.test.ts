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
      'not reached, nothing checks': 'carries on',
      'nothing checks': 'stops', // DBOS compares the name and the place of each step
      'by the platform': 'never undoes reserve, charge', // it refuses the undos too, so cancel with the signal
    },
  },
);
