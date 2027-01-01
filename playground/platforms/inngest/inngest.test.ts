import { fileURLToPath } from 'node:url';
import { appIn, freePort, kill, post, startProcess, until, type Ended } from '../../shared/platform.ts';
import { testPlatform } from '../../shared/tests.ts';

testPlatform('Inngest', async () => {
  const [port, appPort, gateway, gatewayGrpc, executorGrpc] = await Promise.all([0, 0, 0, 0, 0].map(freePort));
  const inngest = `http://127.0.0.1:${port}`;
  const appUrl = `http://127.0.0.1:${appPort}/api/inngest`;
  const server = startProcess('node_modules/.bin/inngest', [
    'dev', '--no-discovery', '--no-poll', '--retry-interval', '1', '--tick', '50', '-u', appUrl, '--host', '127.0.0.1', '-p', String(port),
    '--connect-gateway-port', String(gateway), '--connect-gateway-grpc-port', String(gatewayGrpc), '--connect-executor-grpc-port', String(executorGrpc),
  ], { DO_NOT_TRACK: '1' });
  await until('Inngest', async () => ((await fetch(`${inngest}/health`)).ok ? true : undefined));

  const events = new Map<string, string>();
  const send = async (name: string, data: object) =>
    ((await (await post(`${inngest}/e/key`, { name, data })).json()) as { ids: string[] }).ids[0]!;
  return {
    startApp: (settings) => appIn(
      startProcess('node', ['--no-warnings', fileURLToPath(new URL('app.ts', import.meta.url))], { ...settings, PORT: appPort, INNGEST: inngest }),
      until('the app', async () => ((await fetch(appUrl, { method: 'PUT' })).ok ? true : undefined)),
    ),
    async start(run) {
      const id = await send('order', run);
      if (!events.has(run.id)) events.set(run.id, id);
    },
    async ended({ id }): Promise<Ended | undefined> {
      const answer = await fetch(`${inngest}/v1/events/${events.get(id)}/runs?now=${Date.now()}`);
      if (process.env.DBG) console.log(Date.now(), await answer.clone().text());
      const { data } = (await answer.json()) as { data: { status: string; output: unknown }[] };
      const { status, output } = data[0] ?? {};
      if (status === 'Completed') return { output: String(output) };
      if (status === 'Failed') return { error: JSON.stringify(output) };
      return status === 'Cancelled' ? { error: 'cancelled' } : undefined;
    },
    cancel: ({ id }) => send('cancel', { id }),
    close: () => kill(server),
  };
}, { waits: 12_000 });
