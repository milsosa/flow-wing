import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appIn, freePort, post, startProcess, until, type Ended } from '../../shared/platform.ts';
import type { Start } from '../../shared/run-flow.ts';
import { testPlatform } from '../../shared/tests.ts';

testPlatform(
  'Cloudflare, its local runtime',
  async () => {
    const folder = mkdtempSync(join(tmpdir(), 'playground-'));
    const port = await freePort();
    const config = fileURLToPath(new URL('wrangler.json', import.meta.url));
    const url = `http://127.0.0.1:${port}`;
    const ask = async (path: string, run: Start) => (await post(`${url}${path}`, run)).json();
    const started = new Map<string, Start>();
    const ended = async (run: Start) => ((await ask('/ended', run)) as Ended | null) ?? undefined;
    return {
      startApp: (settings) =>
        appIn(
          startProcess(
            'node_modules/.bin/wrangler',
            [
              'dev',
              '-c',
              config,
              '--ip',
              '127.0.0.1',
              '--port',
              String(port),
              '--inspector-port',
              '0',
              '--persist-to',
              folder,
              '--show-interactive-dev-session=false',
              ...Object.entries(settings).flatMap(([name, value]) => ['--var', `${name}:${value}`]),
            ],
            { WRANGLER_SEND_METRICS: 'false', CI: '1' },
          ),
          until('the app', async () => ((await fetch(`${url}/ready`)).ok ? true : undefined)).then(async () => {
            // The real platform starts open runs again. The local one waits until something happens to them, such as an event
            for (const run of started.values())
              if (!(await ended(run).catch(() => null))) await ask('/wake', run).catch(() => {});
          }),
        ),
      start: (run) => {
        started.set(run.id, run);
        return ask('/start', run);
      },
      cancel: (run) => ask('/cancel', run),
      ended,
      close: async () => rmSync(folder, { recursive: true, force: true }),
    };
  },
  {
    limits: {
      // It finds a step by its name only, so it needs a version
      'renamed, nothing checks': 'repeats charge',
      'moved into a flow, nothing checks': 'repeats charge',
      'removed, nothing checks': 'stops',
      'order of done steps changed, nothing checks': 'stops',
      'nothing checks': 'carries on',
      'by the platform': 'never undoes reserve, charge', // it stops the run at once, so cancel with the signal
    },
    patience: 30_000,
    waits: 10_000,
    skip: ['two apps'], // the platform decides which app gets a run
  },
);
