import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { talkToApp } from '../../shared/serve-app.ts';
import { testPlatform } from '../../shared/tests.ts';

testPlatform(
  'SQLite',
  async () => {
    const folder = mkdtempSync(join(tmpdir(), 'playground-'));
    const app = await talkToApp(fileURLToPath(new URL('app.ts', import.meta.url)), {
      DATABASE: join(folder, 'runs.db'),
    });
    const { cancel: _, ...rest } = app;
    return { ...rest, close: async () => rmSync(folder, { recursive: true }) };
  },
  {
    limits: {
      // It finds a step by its name only, so it needs a version
      'renamed, nothing checks': /^repeats charge/,
      'moved into a flow, nothing checks': /^repeats charge/,
      'not reached, nothing checks': 'carries on',
      'before a done one, nothing checks': /stays open$/,
      'nothing checks': /^(stops|waits)$/,
      // It's for one server, and the app has to start a run only once
      'started twice': /^runs .* twice$/,
      'two apps': /^runs .* twice$/,
    },
    skip: ['by the platform'],
  },
);
