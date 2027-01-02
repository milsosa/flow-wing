// Runs the three flows of "The rest is ordinary JavaScript" on the home page, and writes down when each step starts and ends.
// Only the work inside the steps is made up. npm run record-ordinary
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createFlow, each, type Scope } from '@flow-wing/core';

interface Call {
  row: string;
  from: number;
  to: number;
  end: 'done' | 'failed';
  note: string;
}

const flow = createFlow();
const round = (ms: number) => Math.round(ms / 10) * 10; // timers are never exact

/** Gives the calls of one run. `work` is what a step does: it takes `ms`, and then ends or fails. */
async function record(
  run: (work: (row: string, ms: number, scope: Scope, fails?: string) => Promise<void>) => Promise<unknown>,
) {
  const calls: Call[] = [];
  const start = performance.now();
  const now = () => round(performance.now() - start);
  await run(async (row, ms, { signal }, fails) => {
    const call: Call = { row, from: now(), to: 0, end: 'done', note: 'done' };
    calls.push(call);
    const finished = await sleep(ms, true, { signal }).catch(() => false);
    call.to = now();
    const problem = finished ? fails : 'too slow';
    if (!problem) return;
    Object.assign(call, { end: 'failed', note: problem });
    throw new Error(problem);
  });
  return calls;
}

const atOnce = await record((work) =>
  flow('createReport', async (_: void, { run }) => {
    await Promise.all([
      run((_: void, scope) => work('User', 500, scope)),
      run((_: void, scope) => work('Orders', 1100, scope)),
      run((_: void, scope) => work('Plan', 300, scope)),
    ]);
    await run((_: void, scope) => work('Report', 400, scope));
  })(),
);

const answers: [ms: number, fails?: string][] = [[9000], [400, 'busy'], [600]];
const tryAgain = await record((work) =>
  flow('pay', async (_: void, { run }) => {
    const pay = (_: void, scope: Scope) => {
      const [ms, fails] = answers.shift()!;
      return work('Payment', ms, scope, fails);
    };
    await run(pay, undefined, { timeout: 2000, retry: { attempts: 3, delay: 500, backoff: 'constant' } });
    await run((_: void, scope) => work('Receipt', 400, scope));
  })(),
);

const list = await record((work) => {
  let photo = 0;
  const resize = (ms: number, scope: Scope) => work(`Photo ${++photo}`, ms, scope);
  return flow('resizePhotos', (photos: number[], { run }) => run(each(resize, { concurrency: 2 }), photos))([
    600, 300, 500, 400, 300,
  ]);
});

writeFileSync(process.argv[2]!, `${JSON.stringify({ atOnce, tryAgain, list }, null, 1)}\n`);
