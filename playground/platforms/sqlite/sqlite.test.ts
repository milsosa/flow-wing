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
      // It compares the names, as docs/saving.md says. But an undo takes a position too, and has no name there until it runs, so
      // these look like steps that the run has not done yet
      'before a done one': 'repeats reserve, charge and never undoes reserve, charge',
      'moved into a flow': 'repeats charge and never undoes reserve, charge',
      'a done step renamed': 'stops',
      'a done step removed': 'stops',
      'order of done steps changed': 'stops',
      // It's for one server, and the app has to start a run only once
      'started twice': /^runs .* twice$/,
      'two apps': /^runs .* twice$/,
    },
    skip: [/by the platform/],
  },
);
