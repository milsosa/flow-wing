import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { talkToApp } from '../../shared/serve-app.ts';
import { testPlatform } from '../../shared/tests.ts';

testPlatform('SQLite', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'playground-'));
  const app = await talkToApp(fileURLToPath(new URL('app.ts', import.meta.url)), { DATABASE: join(folder, 'runs.db') });
  const { cancel: _, ...rest } = app;
  return { ...rest, close: async () => rmSync(folder, { recursive: true }) };
});
