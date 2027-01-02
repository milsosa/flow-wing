import assert from 'node:assert/strict';
import { flow, type FlowScope, type Scope } from '@flow-wing/core';

/** Runs a sample that calls `run` without showing the flow around it. */
export const inFlow = <Output>(sample: (run: FlowScope['run']) => Promise<Output>) =>
  flow('f', (_: void, { run }) => sample(run))();

/** A service that never answers, and ends when it is cancelled. */
export const never = (_: unknown, { signal }: Scope) =>
  new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

/** How long the work takes, and the error it ends with. */
export const timed = async (work: () => Promise<unknown>) => {
  const start = Date.now();
  const error: unknown = await work().then(
    () => undefined,
    (failure: unknown) => failure,
  );
  return { ms: Date.now() - start, error };
};
export const near = (ms: number, wanted: number) =>
  assert.ok(ms > wanted - 20 && ms < wanted + 250, `${ms} ms, not ${wanted}`);

/** A console that keeps its lines. */
export const recorder = () => {
  const lines: string[] = [];
  const add = (...parts: unknown[]) => void lines.push(parts.join(' '));
  return { lines, info: add, error: add, log: add };
};

/** A service that keeps what it was given. Not `vi.fn`, because Vitest empties those when another test at the same time starts. */
export const spy = <Given extends unknown[], Output>(work: (...given: Given) => Output) => {
  const calls: Given[] = [];
  const service = (...given: Given) => {
    calls.push(given);
    return work(...given);
  };
  return Object.assign(service, { calls });
};
