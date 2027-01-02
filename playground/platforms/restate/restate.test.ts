import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appIn, freePort, kill, post, startProcess, until, type Ended } from '../../shared/platform.ts';
import { testPlatform } from '../../shared/tests.ts';

testPlatform(
  'Restate',
  async () => {
    const [ingress, admin, node, appPort] = await Promise.all([0, 0, 0, 0].map(freePort));
    const at = (port: number) => `http://127.0.0.1:${port}`;
    const folder = mkdtempSync(join(tmpdir(), 'playground-'));
    const server = startProcess('node_modules/.bin/restate-server', ['--listen-mode', 'tcp'], {
      RESTATE_BASE_DIR: folder,
      RESTATE_DISABLE_TELEMETRY: 'true',
      RESTATE_BIND_ADDRESS: `127.0.0.1:${node}`,
      RESTATE_ADMIN__BIND_ADDRESS: `127.0.0.1:${admin}`,
      RESTATE_INGRESS__BIND_ADDRESS: `127.0.0.1:${ingress}`,
    });
    await until('Restate', async () => ((await fetch(`${at(admin!)}/health`)).ok ? true : undefined));
    await until('Restate', async () => ((await fetch(`${at(ingress!)}/restate/health`)).ok ? true : undefined));

    const invocations = new Map<string, string>();
    return {
      startApp: (settings) =>
        appIn(
          startProcess('node', ['--no-warnings', fileURLToPath(new URL('app.ts', import.meta.url))], {
            ...settings,
            PORT: appPort,
          }),
          // The same address for other code, which Restate advises against
          until('the app', () => post(`${at(admin!)}/deployments`, { uri: at(appPort!), force: true })),
        ),
      async start({ id, kind }) {
        const answer = await post(`${at(ingress!)}/order/${id}/run/send`, kind);
        invocations.set(id, ((await answer.json()) as { invocationId: string }).invocationId);
      },
      async ended({ id }): Promise<Ended | undefined> {
        const answer = await fetch(`${at(ingress!)}/restate/workflow/order/${id}/output`);
        if (answer.status === 470) return undefined;
        const body = (await answer.json()) as string | { message: string };
        return answer.ok ? { output: String(body) } : { error: JSON.stringify(body) };
      },
      cancel: async ({ id }) => {
        const answer = await fetch(`${at(admin!)}/invocations/${invocations.get(id)}/cancel`, { method: 'PATCH' });
        if (!answer.ok) throw new Error(`${answer.status} ${await answer.text()}`);
      },
      async close() {
        await kill(server);
        rmSync(folder, { recursive: true });
      },
    };
  },
  {
    // It compares the steps, and tries again until the old code is back
    limits: { 'code-change.': 'waits' },
    patience: 8000,
    skip: [/^concurrency\.two-workers$/], // the platform decides which app gets a run
  },
);
