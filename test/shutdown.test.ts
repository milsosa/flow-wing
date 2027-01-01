import { describe, expect, it, vi } from 'vitest';
import { createFlow, withUndo } from '../src/index.ts';
import type { Journal, Scope } from '../src/index.ts';
import { OpenRuns } from '../src/internal/open-runs.ts';
import { boom, failure, sleep } from './helpers.ts';

const setUp = () => {
  const log: string[] = [];
  const flow = createFlow();
  const reserve = withUndo(
    () => void log.push('reserve'),
    () => void log.push('release'),
  );
  const ship = async (ms: number, { signal }: Scope) => {
    await sleep(ms);
    if (!signal.aborted) log.push('ship');
  };
  const order = flow('order', async (ms: number, { run }) => {
    await run(reserve, undefined);
    await run(ship, ms);
    return 'done';
  });
  return { log, flow, order };
};

describe('shutdown', () => {
  it('lets open runs end, starts no new ones, and takes no longer than they do', async () => {
    const { log, flow, order } = setUp();
    const open = order(30);
    const start = performance.now();
    const stopped = flow.shutdown();
    expect((await failure(order(0))).message).toBe('order: the app is shutting down');
    await stopped;
    expect(performance.now() - start).toBeLessThan(2000);
    expect(log).toEqual(['reserve', 'ship']);
    expect(await open).toBe('done');
  });

  it('cancels and undoes what takes too long, and waits for that', async () => {
    const { log, flow, order } = setUp();
    const open = failure(order(50));
    await flow.shutdown({ timeout: 5 });
    expect(log).toEqual(['reserve', 'release']);
    expect((await open).message).toBe('order > ship: the app is shutting down');
  });

  it('leaves a run with a journal as it is, because it carries on later', async () => {
    const { log, flow, order } = setUp();
    const journal: Journal = { record: (_, work) => work() };
    const open = order(50, { journal });
    await flow.shutdown({ timeout: 5 });
    expect(log).toEqual(['reserve']);
    expect(await open).toBe('done');
  });

  it('still obeys the signal of the caller, and still lets a step of an open run call a flow by hand', async () => {
    const { flow, order } = setUp();
    const reason = new Error('the visitor left');
    expect((await failure(order(50, { signal: AbortSignal.abort(reason) }))).cause).toBe(reason);

    const byHand = async (_: void, scope: Scope) => (await sleep(20), order(0, scope));
    const open = flow('outer', (_, { run }) => run(byHand))();
    await flow.shutdown();
    expect(await open).toBe('done');
  });

  it('waits for runs that fail too, for those of this app only, and can be called twice', async () => {
    const { flow } = setUp();
    const other = setUp();
    const open = failure(flow('f', (_, { run }) => run(() => sleep(20).then(boom)))());
    const ended = vi.fn();
    const long = other.order(60).then(ended);
    await Promise.all([flow.shutdown(), flow.shutdown()]);
    expect((await open).message).toContain('boom');
    expect(ended).not.toHaveBeenCalled();
    await long;
    await flow.shutdown(); // nothing is open
    await expect(flow.shutdown({ timeout: NaN })).rejects.toThrow('timeout must be');
  });

  it('forgets a run once it has ended, so that memory does not grow', async () => {
    const openRuns = new OpenRuns();
    const options = { signal: undefined, path: [], hasJournal: false };
    const open = openRuns.track('f', options, () => sleep(5));
    expect(openRuns.runs.size).toBe(1);
    await open;
    await openRuns.track('f', options, () => Promise.reject(new Error('no'))).catch(() => {});
    expect(openRuns.runs.size).toBe(0);
  });
});
