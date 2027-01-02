// Runs each case of a script and writes down what happens. A script gets a process of its own, started by `recordCases`.
import { fork } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ExampleError } from './find.ts';
import { watchRuns } from './library.ts';
import type { RunEvent } from './library.ts';

/** One case. All times are in ms since its flow started. */
export interface RecordedCase {
  title: string;
  flow: string;
  events: RunEvent[];
  log: { at: number; text: string }[];
  outcome: { at: number; text: string };
}
type Answer = { cases: RecordedCase[] } | { problem: string };

const LONGEST = 30_000; // ms for one case

export function recordCases(repository: string, script: string): Promise<RecordedCase[]> {
  const child = fork(import.meta.filename, [join(repository, script)], {
    cwd: repository,
    execArgv: ['--no-warnings', '--import', new URL('use-recorder.ts', import.meta.url).href],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let complaints = '';
  child.stderr!.on('data', (text) => (complaints += text));
  return new Promise((resolve, reject) => {
    const refuse = (problem: string) => reject(new ExampleError(script, problem));
    child.once('message', (answer: Answer) => ('cases' in answer ? resolve(answer.cases) : refuse(answer.problem)));
    child.once('close', () => refuse(`it ended before its cases were recorded.\n${complaints}`)); // ignored after an answer
  });
}

if (import.meta.main) {
  const answer: Answer = await recordAll(process.argv[2]!).catch((error) => ({ problem: error.message }));
  process.send!(answer, () => process.exit());
}

async function recordAll(path: string): Promise<Answer> {
  const { cases } = await import(pathToFileURL(path).href);
  if (!cases || typeof cases !== 'object' || Object.keys(cases).length === 0)
    return { problem: "it has to export its cases: `export const cases = { 'What happens': () => … }`." };
  const recorded = [];
  for (const [title, run] of Object.entries<() => unknown>(cases)) recorded.push(await recordCase(title, run));
  return { cases: recorded };
}

async function recordCase(title: string, run: () => unknown): Promise<RecordedCase> {
  const wrong = (problem: string) => new Error(`the case "${title}" ${problem}`);
  const printed: { at: number; text: string }[] = [];
  const print = (...parts: unknown[]) => void printed.push({ at: performance.now(), text: parts.join(' ') });
  Object.assign(console, { log: print, info: print, error: print });

  const watched = watchRuns({ info: print, error: print });
  const outcome = await endsInTime(Promise.resolve().then(run), title).catch((error) => {
    throw wrong(`failed: ${error?.message ?? error}. It has to catch what its flow throws, and return how it ended.`);
  });
  const endedAt = performance.now();
  await endsInTime(watched.allEnded(), title); // what is undone after the visitor has left is a part of the case too

  const { events } = watched;
  const flows = events.filter(({ on, path }) => on === 'start' && path.length === 1);
  if (flows.length !== 1) throw wrong(`has to run one flow, but it ran ${flows.length}.`);
  if (typeof outcome !== 'string' || !outcome) throw wrong('has to return how it ended, as a sentence.');
  const began = events[0]!.t;
  const since = (time: number) => Math.max(0, Math.round((time - began) * 10) / 10);
  return {
    title,
    flow: flows[0]!.path[0]!,
    events: events.map((event) => ({ ...event, t: since(event.t) })),
    log: printed.map(({ at, text }) => ({ at: since(at), text: text.trim() })),
    outcome: { at: since(endedAt), text: outcome },
  };
}

async function endsInTime<Out>(work: Promise<Out>, title: string): Promise<Out> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the case "${title}" took longer than ${LONGEST / 1000} seconds`)),
      LONGEST,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
