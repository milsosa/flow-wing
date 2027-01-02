import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { circuitBreaker, ConsecutiveBreaker, handleAll } from 'cockatiel';
import { createFlow, createRunner, logTo, withUndo, type Journal, type Scope } from '@flow-wing/core';
import { Keyv } from 'keyv';
import pLimit from 'p-limit';
import pThrottle from 'p-throttle';
import { pino } from 'pino';
import { register } from 'prom-client';
import { breakers } from './breaker.ts';
import { caching } from './cache.ts';
import { limits, type Limit } from './limit.ts';
import { locks } from './lock.ts';
import { measure } from './measure.ts';
import { saveIn } from './save.ts';
import { together } from './together.ts';

const once = { retry: false } as const;

test('logTo takes pino, and measure fills a histogram', async () => {
  const lines: string[] = [];
  const logger = pino({}, { write: (line: string) => void lines.push(line) });
  const runner = createRunner({ hooks: [logTo(logger), measure] });
  await runner.run(createFlow()('pay', async (_: void, { run }) => run(async function charge() {})));
  assert.match(lines.join(), /pay > charge/);
  assert.match(await register.metrics(), /step_seconds_count\{step="pay\.charge",ok="true"\} 1/);
});

test('limits: p-limit keeps two at once, p-throttle spreads calls', async () => {
  const flow = createFlow({ plugins: { limit: limits() } });
  let busy = 0;
  let most = 0;
  const call = async () => {
    most = Math.max(most, ++busy);
    await sleep(20);
    busy--;
  };
  const two: Limit = pLimit(2);
  await flow(
    'f',
    async (_: void, { run }) =>
      void (await Promise.all([1, 2, 3, 4, 5].map(() => run(call, undefined, { limit: () => two })))),
  )();
  assert.equal(most, 2);

  const perSecond: Limit = pThrottle({ limit: 2, interval: 200 })((work) => work());
  const start = Date.now();
  await flow(
    'g',
    async (_: void, { run }) =>
      void (await Promise.all(
        [1, 2, 3, 4, 5].map(() => run(async () => {}, undefined, { limit: () => perSecond, timeout: 50 })),
      )),
  )();
  assert.ok(Date.now() - start >= 390, `${Date.now() - start} ms`);
});

test('limits: a cancelled run does not wait for its turn, and its step never starts', async () => {
  const flow = createFlow({ plugins: { limit: limits() } });
  const one: Limit = pLimit(1);
  const blocked = one(() => sleep(100));
  let ran = false;
  const start = Date.now();
  await assert.rejects(
    flow('f', async (_: void, { run }) =>
      run(
        async () => {
          ran = true;
        },
        undefined,
        { limit: () => one },
      ),
    )(undefined, { signal: AbortSignal.timeout(20) }),
  );
  assert.ok(Date.now() - start < 80);
  await blocked;
  await sleep(20);
  assert.equal(ran, false);
});

test('cache: runs once for a key, and the undo really runs', async () => {
  const flow = createFlow({ ...once, plugins: { cache: caching(new Keyv()) } });
  let loads = 0;
  let undone = 0;
  const load = withUndo(
    async (key: string) => {
      loads++;
      return { key };
    },
    async () => void undone++,
  );
  const f = flow('f', async (fail: boolean, { run }) => {
    const a = await run(load, 'rate:EUR', { cache: (key) => key });
    if (fail) throw new Error('no');
    return a;
  });
  assert.deepEqual(await f(false), { key: 'rate:EUR' });
  assert.deepEqual(await f(false), { key: 'rate:EUR' });
  assert.equal(loads, 1);
  await assert.rejects(f(true));
  assert.equal(undone, 1);
});

test('locks: one at a time for a name, also after a timeout, and nothing is kept', async () => {
  const flow = createFlow({ ...once, plugins: { lock: locks() } });
  const log: string[] = [];
  const work = async (name: string) => {
    log.push(`${name} starts`);
    await sleep(40);
    log.push(`${name} ends`);
  };
  const f = flow('f', (name: string, { run }) => run(work, name, { lock: 'john', timeout: 30 }));
  const g = flow('g', (name: string, { run }) => run(work, name, { lock: 'john' }));
  await Promise.allSettled([f('a'), g('b'), g('c')]);
  assert.deepEqual(log, ['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
});

test('breaker: opens after five failures in a row, and a cancelled call does not count', async () => {
  const flow = createFlow({ ...once, plugins: { breaker: breakers() } });
  const payments = circuitBreaker(handleAll, { halfOpenAfter: 10_000, breaker: new ConsecutiveBreaker(5) });
  let calls = 0;
  const charge = async (ok: boolean, { signal }: Scope) => {
    calls++;
    await sleep(5, undefined, { signal });
    if (!ok) throw new Error('down');
    return 'paid';
  };
  const pay = flow('pay', (ok: boolean, { run }) => run(charge, ok, { breaker: payments }));
  for (let i = 0; i < 8; i++) await assert.rejects(pay(true, { signal: AbortSignal.timeout(1) }));
  assert.equal(await pay(true), 'paid');
  for (let i = 0; i < 5; i++) await assert.rejects(pay(false));
  const before = calls;
  await assert.rejects(pay(true), /[Bb]reaker/);
  assert.equal(calls, before);
});

test('breaker: closes again after its pause', async () => {
  const flow = createFlow({ ...once, plugins: { breaker: breakers() } });
  const payments = circuitBreaker(handleAll, { halfOpenAfter: 50, breaker: new ConsecutiveBreaker(5) });
  const pay = flow('pay', (ok: boolean, { run }) =>
    run(
      async (ok: boolean) => {
        if (!ok) throw new Error('down');
        return 'paid';
      },
      ok,
      { breaker: payments },
    ),
  );
  for (let i = 0; i < 5; i++) await assert.rejects(pay(false));
  await assert.rejects(pay(true));
  await sleep(60);
  assert.equal(await pay(true), 'paid');
});

test('cache: steps at the same moment all run, and a failure is not kept', async () => {
  const flow = createFlow({ ...once, plugins: { cache: caching(new Keyv()) } });
  let loads = 0;
  let broken = true;
  const load = async () => {
    loads++;
    await sleep(5);
    if (broken) throw new Error('x');
    return 1;
  };
  const f = flow('f', (_: void, { run }) => run(load, undefined, { cache: 'a' }));
  await assert.rejects(f());
  broken = false;
  await Promise.all([f(), f()]);
  await f();
  assert.equal(loads, 3);
});

test('locks: an undo takes the lock of its step', async () => {
  const flow = createFlow({ ...once, plugins: { lock: locks() } });
  let busy = 0;
  let most = 0;
  const work = async () => {
    most = Math.max(most, ++busy);
    await sleep(10);
    busy--;
  };
  const f = flow('f', async (fail: boolean, { run }) => {
    await run(withUndo(work, work), undefined, { lock: 'john' });
    if (fail) throw new Error('x');
  });
  await Promise.allSettled([f(true), f(true), f(false)]);
  assert.equal(most, 1);
});

test('limits: two flows share one limit', async () => {
  const flow = createFlow({ plugins: { limit: limits() } });
  const one: Limit = pLimit(1);
  let busy = 0;
  let most = 0;
  const call = async () => {
    most = Math.max(most, ++busy);
    await sleep(10);
    busy--;
  };
  const make = (name: string) => flow(name, (_: void, { run }) => run(call, undefined, { limit: () => one }));
  await Promise.all([make('a')(), make('b')()]);
  assert.equal(most, 1);
});

test('all together, as at the top of the page', async () => {
  const { lines, runner, withdraw, saved } = await together();
  await Promise.all([
    runner.run(withdraw, { account: 'a', currency: 'EUR', amount: 1 }),
    runner.run(withdraw, { account: 'a', currency: 'EUR', amount: 2 }),
  ]);
  await runner.run(withdraw, { account: 'a', currency: 'EUR', amount: 3 });
  assert.equal(saved.most, 1);
  assert.equal(saved.loads, 2); // two at the same moment, and the third from the cache
  assert.equal(saved.changes, 3);
  assert.match(lines.join(), /withdraw > changeBalance/);
});

const setup = () => {
  const db = new DatabaseSync(':memory:');
  const did: string[] = [];
  const step = (name: string, work = async (): Promise<unknown> => name) =>
    Object.defineProperty(async () => (did.push(name), work()), 'name', { value: name });
  return { db, did, step };
};
class Crash extends Error {}
/** Dies inside the step that is named: its output is never saved, and nothing after it happens. */
const until = (dead: string, journal: Journal): Journal => ({
  id: journal.id,
  record: (step, work) => (step.name.endsWith(dead) ? new Promise(() => {}) : journal.record(step, work)),
});

test('saved runs: carry on after a crash', async () => {
  const { db, did, step } = setup();
  const order = createFlow(once)('order', async (_: void, { run }) => [
    await run(step('reserve')),
    await run(step('charge')),
    await run(step('nothing', async () => undefined)),
    await run(step('ship')),
  ]);
  void order(undefined, { journal: until('ship', saveIn(db, '1')) });
  await sleep(20);
  assert.deepEqual(await order(undefined, { journal: saveIn(db, '1') }), ['reserve', 'charge', undefined, 'ship']);
  assert.deepEqual(did, ['reserve', 'charge', 'nothing', 'ship']);
});

test('saved runs: a failure stays a failure when the crash comes while undoing', async () => {
  const { db, did, step } = setup();
  let broken = true;
  const ship = step('ship', async () => {
    if (broken) throw new Error('no courier');
  });
  const order = createFlow(once)('order', async (_: void, { run }) => {
    await run(withUndo(step('reserve'), step('unreserve')));
    await run(withUndo(step('charge'), step('refund')));
    await run(ship);
  });
  void order(undefined, { journal: until('undo reserve', saveIn(db, '1')) }).catch(() => {});
  await sleep(20);
  broken = false; // the courier is back
  await assert.rejects(order(undefined, { journal: saveIn(db, '1') }), /no courier/);
  assert.deepEqual(did, ['reserve', 'charge', 'ship', 'refund', 'unreserve']);
});

// What happens to an open run when the flow is changed
for (const [change, names, expected] of [
  ['a new step at the end', ['reserve', 'charge', 'ship', 'thank'], ['ship', 'thank']],
  ['a new step that the run has not reached', ['reserve', 'charge', 'pack', 'ship'], ['pack', 'ship']],
  ['a done step renamed', ['reserve', 'chargeCard', 'ship'], null],
  ['a done step removed', ['reserve', 'ship'], null],
  ['the order changed', ['charge', 'reserve', 'ship'], null],
] as const)
  test(`changed flow: ${change}: ${expected ? `runs ${expected}` : 'stops, and nothing runs'}`, async () => {
    const { db, did, step } = setup();
    const make = (list: readonly string[]) =>
      createFlow(once)('order', async (_: void, { run }) => {
        for (const name of list) await run(withUndo(step(name), step(`undo of ${name}`)));
      });
    void make(['reserve', 'charge', 'ship'])(undefined, { journal: until('ship', saveIn(db, '1')) });
    await sleep(20);
    did.length = 0;
    const again = make(names)(undefined, { journal: saveIn(db, '1') });
    if (expected) await again;
    else await assert.rejects(again, /flow has changed since run 1/);
    assert.deepEqual(did, expected ?? []);
  });

test('changed flow: a step added before a done one is not always noticed', async () => {
  const { db, did, step } = setup();
  const make = (names: string[]) =>
    createFlow(once)('order', async (_: void, { run }) => {
      for (const name of names)
        await run(name === 'check' ? step(name) : withUndo(step(name), step(`undo of ${name}`)));
    });
  void make(['reserve', 'charge', 'ship'])(undefined, { journal: until('ship', saveIn(db, '1')) });
  await sleep(20);
  did.length = 0;
  await make(['reserve', 'check', 'charge', 'ship'])(undefined, { journal: saveIn(db, '1') });
  assert.deepEqual(did, ['check', 'charge', 'ship']); // charged twice
});

test('saved runs: flows at the same time inside one carry on, each from its own place', async () => {
  const { db, did, step } = setup();
  const flow = createFlow(once);
  const line = (name: string, ms: number) =>
    flow(name, async (_: void, { run }) => {
      await run(step(`${name} 1`, () => sleep(ms, name)));
      return run(step(`${name} 2`, () => sleep(ms, name)));
    });
  const both = (slow: number, fast: number) =>
    flow('both', async (_: void, { run }) => Promise.all([run(line('a', slow)), run(line('b', fast))]));
  void both(30, 5)(undefined, { journal: until('a 2', saveIn(db, '1')) });
  await sleep(60);
  did.length = 0;
  assert.deepEqual(await both(5, 30)(undefined, { journal: saveIn(db, '1') }), ['a', 'b']);
  assert.deepEqual(did, ['a 2']);
});

test('changed flow: a changed output is not noticed', async () => {
  const { db } = setup();
  const make = (output: unknown) =>
    createFlow(once)('order', async (_: void, { run }) =>
      run(async function price() {
        return output;
      }),
    );
  await make(1)(undefined, { journal: saveIn(db, '1') });
  assert.equal(await make({ amount: 1 })(undefined, { journal: saveIn(db, '1') }), 1);
});

test('saved runs: carry on after the process was really killed', () => {
  const folder = mkdtempSync(join(tmpdir(), 'saved-runs-'));
  const run = (kill: string) =>
    spawnSync(
      process.execPath,
      ['--no-warnings', fileURLToPath(new URL('./killed.ts', import.meta.url)), join(folder, 'runs.db'), kill],
      { encoding: 'utf8' },
    );
  const first = run('ship');
  assert.equal(first.signal, 'SIGKILL');
  assert.equal(first.stdout, 'reserve\ncharge\nship\n');
  assert.equal(run('').stdout, 'ship\ndone: TRACK-1\n'); // ship runs again: its output was not saved yet
  assert.equal(run('').stdout, 'done: TRACK-1\n');
});
