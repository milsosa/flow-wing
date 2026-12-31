import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, vi } from 'vitest';
import { asResult, flow, withUndo } from '../src/index.ts';
import type { Hooks, StepInfo } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

describe('hooks', () => {
  const pathOf = ({ path, kind }: StepInfo) => `${kind} ${path.join(' > ')}`;

  it('are told about every step, the flow itself, nested ones and retries included', async () => {
    const seen: string[] = [];
    const hooks: Hooks = {
      onStart: (step) => seen.push(`start ${pathOf(step)}`),
      onEnd: (step, { ok }) => seen.push(`${ok ? 'ok' : 'failed'} ${pathOf(step)}`),
    };
    let calls = 0;
    const get = (n: number) => (++calls === 1 ? boom() : n);
    const load = flow('load', (n: number, { run }) => run(get, n));
    const f = flow('f', (n: number, { run }) => run(load, n, { retry: { attempts: 2, delay: 0 } }));
    expect(await f(7, { hooks })).toBe(7);
    expect(seen).toEqual([
      'start step f',
      'start step f > load', // once, because its tries are not steps of their own
      'start step f > load > get',
      'failed step f > load > get',
      'start step f > load > get',
      'ok step f > load > get',
      'ok step f > load',
      'ok step f',
    ]);
  });

  it('get the output or the error, the time it took, and the same step object at the start and end', async () => {
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const signal = expect.any(AbortSignal);
    const double = async (n: number) => n * 2;
    const f = flow('f', async (n: number, { run }) => run(boom, await run(double, n)));
    const error = await failure(f(2, { hooks: { onStart, onEnd } }));
    expect(onEnd.mock.calls).toEqual([
      [
        { name: 'double', path: ['f', 'double'], kind: 'step', input: 2, signal },
        { ok: true, value: 4, ms: expect.any(Number) },
      ],
      [
        { name: 'boom', path: ['f', 'boom'], kind: 'step', input: 4, signal },
        { ok: false, error, handled: false, ms: expect.any(Number) },
      ],
      [
        { name: 'f', path: ['f'], kind: 'step', input: 2, signal },
        { ok: false, error, handled: false, ms: expect.any(Number) },
      ],
    ]);
    expect(onEnd.mock.calls[2]?.[0]).toBe(onStart.mock.calls[0]?.[0]);
  });

  it('are told whether a failure was handled, but a cancelled step is not', async () => {
    const seen: unknown[] = [];
    const hooks: Hooks = { onEnd: ({ name }, result) => seen.push([name, result.ok || result.handled]) };
    await flow('f', (_, { run }) => run(asResult(boom)))(undefined, { hooks });
    expect(seen).toEqual([
      ['boom', true],
      ['f', true],
    ]);

    seen.length = 0;
    const hang = () => sleep(10_000);
    const f = flow('f', (_, { run }) => run(asResult(hang)));
    await failure(f(undefined, { hooks, signal: AbortSignal.timeout(5) }));
    expect(seen).toEqual([
      ['hang', false],
      ['f', false],
    ]);
  });

  it('can be several, for example one for logs and one for metrics', async () => {
    const seen: string[] = [];
    const named = (name: string): Hooks => ({
      onStart: () => seen.push(`${name} start`),
      onEnd: () => seen.push(`${name} end`),
    });
    await flow('f', () => {})(undefined, { hooks: [named('logs'), named('metrics')] });
    expect(seen).toEqual(['logs start', 'metrics start', 'logs end', 'metrics end']);
  });

  it('can choose which steps they are told about', async () => {
    const seen: string[] = [];
    const hooks: Hooks = {
      when: ({ name }) => name === 'b',
      onStart: ({ name }) => seen.push(`start ${name}`),
      onEnd: ({ name }) => seen.push(`end ${name}`),
    };
    const a = () => {};
    const b = () => {};
    await flow('f', (_, { run }) => Promise.all([run(a), run(b)]))(undefined, { hooks });
    expect(seen).toEqual(['start b', 'end b']);
  });

  it("can't break a step: what they throw is reported on its own", async () => {
    const reported = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {});
    const hooks: Hooks = { onStart: boom, runInside: boom, onEnd: boom };
    expect(await flow('f', (_, { run }) => run(() => 1))(undefined, { hooks })).toBe(1);
    expect(reported).toHaveBeenCalledTimes(6);
    expect(() => reported.mock.calls[0]?.[0]()).toThrow('boom');
    reported.mockRestore();
  });

  it('runInside covers the undos of what had finished inside a failed step', async () => {
    const storage = new AsyncLocalStorage<string>();
    const hooks: Hooks = { runInside: ({ name }, call) => storage.run(name, call) };
    const seen: (string | undefined)[] = [];
    const hold = withUndo(
      function hold() {},
      () => seen.push(storage.getStore()),
    );
    const both = flow('both', (_, { run }) => Promise.all([run(hold), run(() => sleep(5).then(boom))]));
    const watch: Hooks = { onStart: ({ kind }) => kind === 'undo' && seen.push(storage.getStore()) };
    await failure(flow('f', (_, { run }) => run(both))(undefined, { hooks: [hooks, watch] }));
    expect(seen).toEqual(['both', 'undo hold']);
  });

  it('runInside can not fail a step, skip it or run it twice', async () => {
    const step = vi.fn(() => 1);
    for (const runInside of [() => {}, (_: unknown, call: () => void) => (call(), call())]) {
      expect(await flow('f', (_, { run }) => run(step))(undefined, { hooks: { runInside } })).toBe(1);
    }
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('ms is how long the step took', async () => {
    const took: number[] = [];
    const hooks: Hooks = { onEnd: (_, { ms }) => took.push(ms) };
    for (const next of [() => {}, boom]) {
      await flow('f', (_, { run }) => run(() => sleep(50).then(next)))(undefined, { hooks }).catch(() => {});
    }
    expect(took).toHaveLength(4);
    for (const ms of took) expect(ms).toSatisfy((n: number) => n > 45 && n < 200);
  });
});
