// For platforms that are only a library: a way for the tests to start runs in the app, and to see how they ended.
import { createServer } from 'node:http';
import type { AppSettings, Start } from './run-flow.ts';
import { appIn, freePort, post, startProcess, until, type App, type Ended } from './platform.ts';

export function serveApp(app: {
  start(run: Start): Promise<unknown>;
  ended(run: Start): Promise<Ended | undefined>;
  cancel?(run: Start): Promise<unknown>;
}) {
  createServer((request, response) => {
    void (async () => {
      let body = '';
      for await (const part of request) body += part;
      const run = JSON.parse(body || '{}') as Start;
      const answer = { '/start': app.start, '/ended': app.ended, '/cancel': app.cancel }[request.url!];
      response.end(JSON.stringify((await answer?.(run)) ?? null));
    })().catch((error: unknown) => {
      response.statusCode = 500;
      response.end(String(error));
    });
  }).listen(Number(process.env.PORT), '127.0.0.1');
}

/** The other side of `serveApp`, in the tests. */
export async function talkToApp(file: string, env: object) {
  const ports = [await freePort(), await freePort()] as const;
  const ask = async (path: string, run: Start) => (await post(`http://127.0.0.1:${ports[0]}${path}`, run)).json();
  const startOn = (port: number, settings: AppSettings): App =>
    appIn(
      startProcess('node', ['--no-warnings', file], { ...env, ...settings, PORT: String(port) }),
      until('the app', async () => fetch(`http://127.0.0.1:${port}/ready`)),
    );
  return {
    startApp: (settings: AppSettings) => startOn(ports[0], settings),
    startSecondApp: (settings: AppSettings) => startOn(ports[1], settings),
    start: (run: Start) => ask('/start', run),
    cancel: (run: Start) => ask('/cancel', run),
    ended: async (run: Start) => ((await ask('/ended', run)) as Ended | null) ?? undefined,
  };
}
