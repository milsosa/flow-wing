import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AppSettings, Start } from './run-flow.ts';

export type Ended = { readonly output: string } | { readonly error: string };

/** What the tests need from a platform. */
export interface Platform {
  /** Starts a process with the app in it. */
  startApp(settings: AppSettings): App;
  start(run: Start): Promise<unknown>;
  /** How a run ended, or `undefined` while it's open. */
  ended(run: Start): Promise<Ended | undefined>;
  /** Cancels a run with what the platform has for it. */
  cancel?(run: Start): Promise<unknown>;
  /** Starts a second app that also finds the open runs, if two can. */
  startSecondApp?(settings: AppSettings): App;
  close(): Promise<unknown>;
}

export interface App {
  kill(): Promise<unknown>;
  /** Resolves when it answers. It may carry on with open runs before that. */
  readonly ready: Promise<unknown>;
}

const running = new Set<ChildProcess>();
process.on('exit', () => running.forEach((child) => void kill(child)));

/** An app that is a process of its own. */
export const appIn = (child: ChildProcess, ready: Promise<unknown>): App => ({ kill: () => kill(child), ready });

/** Starts a process in a group of its own, so that `kill` also ends the ones it starts. */
export function startProcess(command: string, args: string[], env: object = {}, cwd = process.cwd()): ChildProcess {
  const child = spawn(command, args, {
    cwd,
    detached: true,
    env: { ...process.env, ...env },
    stdio: ['ignore', process.env.SHOW_LOGS ? 'inherit' : 'ignore', process.env.SHOW_LOGS ? 'inherit' : 'ignore'],
  });
  running.add(child);
  child.on('exit', () => running.delete(child));
  return child;
}

export async function kill(child: ChildProcess) {
  if (!running.has(child)) return;
  const ended = new Promise((resolve) => child.once('exit', resolve));
  process.kill(-child.pid!, 'SIGKILL');
  await ended;
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Asks until there is an answer that isn't `undefined`. */
export async function until<T>(what: string, ask: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const answer = await ask().catch(() => undefined);
    if (answer !== undefined) return answer;
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await sleep(40);
  }
}

export const post = async (url: string, body: unknown, headers: object = {}) => {
  const answer = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`${url}: ${answer.status} ${await answer.text()}`);
  return answer;
};
