import { fileURLToPath } from 'node:url';
import { appIn, freePort, kill, post, startProcess, until, type Ended } from '../../shared/platform.ts';
import { testPlatform } from '../../shared/tests.ts';

testPlatform(
  'Inngest',
  async () => {
    const [port, appPort, gateway, gatewayGrpc, executorGrpc] = await Promise.all([0, 0, 0, 0, 0].map(freePort));
    const inngest = `http://127.0.0.1:${port}`;
    const appUrl = `http://127.0.0.1:${appPort}/api/inngest`;
    const server = startProcess(
      'node_modules/.bin/inngest',
      [
        'dev',
        '--no-discovery',
        '--no-poll',
        '--retry-interval',
        '1',
        '--tick',
        '50',
        '-u',
        appUrl,
        '--host',
        '127.0.0.1',
        '-p',
        String(port),
        '--connect-gateway-port',
        String(gateway),
        '--connect-gateway-grpc-port',
        String(gatewayGrpc),
        '--connect-executor-grpc-port',
        String(executorGrpc),
      ],
      { DO_NOT_TRACK: '1' },
    );
    await until('Inngest', async () => ((await fetch(`${inngest}/health`)).ok ? true : undefined));

    /** More than one if a run was started twice. Only the first one leads to a run. */
    const events = new Map<string, string[]>();
    const send = async (name: string, data: object) =>
      ((await (await post(`${inngest}/e/key`, { name, data })).json()) as { ids: string[] }).ids[0]!;
    return {
      startApp: (settings) =>
        appIn(
          startProcess('node', ['--no-warnings', fileURLToPath(new URL('app.ts', import.meta.url))], {
            ...settings,
            PORT: appPort,
            INNGEST: inngest,
          }),
          until('the app', async () => ((await fetch(appUrl, { method: 'PUT' })).ok ? true : undefined)),
        ),
      async start(run) {
        const id = await send('order', run);
        events.set(run.id, [...(events.get(run.id) ?? []), id]);
      },
      async ended({ id }): Promise<Ended | undefined> {
        const runs = async (event: string) => {
          // With the time, because the answer is cached for 15 seconds
          const answer = await fetch(`${inngest}/v1/events/${event}/runs?now=${Date.now()}`);
          return ((await answer.json()) as { data: { status: string; output: unknown }[] }).data;
        };
        const { status, output } = (await Promise.all((events.get(id) ?? []).map(runs))).flat()[0] ?? {};
        // The output comes a moment after the status
        if (output == null && status !== 'Cancelled') return undefined;
        if (status === 'Completed') return { output: String(output) };
        if (status === 'Failed') return { error: JSON.stringify(output) };
        return status === 'Cancelled' ? { error: 'cancelled' } : undefined;
      },
      cancel: ({ id }) => send('cancel', { id }),
      close: () => kill(server),
    };
  },
  {
    limits: {
      // It finds a step by its name only, so it can't tell that the code has changed
      'code-change.rename-done': 'repeats charge',
      'code-change.move-into-subflow': 'repeats charge',
      'code-change.remove-done': 'never undoes reserve',
      'code-change.': 'carries on',
      'cancel.platform-api': 'never undoes reserve, charge', // it stops the run at once, so cancel with the signal
    },
    waits: 20_000,
    skip: [/^concurrency\.two-workers$/], // the platform decides which app gets a run
  },
);
