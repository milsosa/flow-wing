// The tests that every platform has to pass before we say that flows work on it.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, it } from 'node:test';
import { changes, flowFor, type ChangeId } from './flows.ts';
import { until, type App, type Ended, type Platform } from './platform.ts';
import type { AppSettings, Start } from './run-flow.ts';
import { World, type KillPoint, type Plan } from './world.ts';

export type Limit = string | RegExp | { readonly match: RegExp; readonly label: string };

export interface Expected {
  /** What a test ends with where it isn't `right`, matched against its stable test ID. */
  readonly limits?: Record<string, Limit>;
  /** How long a run may take after the last crash, before it counts as still open. */
  readonly patience?: number;
  /** How long an open run may do nothing after a change of the code, before it counts as waiting. */
  readonly waits?: number;
  /** Tests that can't run on the platform, or end in another way each time (matched against stable test IDs). */
  readonly skip?: readonly RegExp[];
}

export interface TestResult {
  readonly id: string;
  readonly row: string;
  readonly rowLabel: string;
  readonly title: string;
  readonly status: 'pass' | 'fail' | 'skip';
  readonly expected: string;
  readonly actual?: string;
  readonly error?: string;
}

export interface PlatformReport {
  readonly platform: string;
  readonly results: readonly TestResult[];
}

const formatLimit = (limit: Limit): string =>
  typeof limit === 'string' ? limit : limit instanceof RegExp ? limit.source : limit.label;

const assertLimit = (verdict: string, limit: Limit) => {
  if (typeof limit === 'string') assert.equal(verdict, limit);
  else if (limit instanceof RegExp) assert.match(verdict, limit);
  else assert.match(verdict, limit.match);
};

/** What `what` has to be called with when nothing crashes: the same flow without a platform. */
async function runPlainly(kind: string, refuses?: string) {
  const calls: string[] = [];
  const call = async (what: string) => {
    await sleep(what === 'breakfast' ? 50 : what === 'seat' ? 10 : 1);
    calls.push(what);
    if (what === refuses) throw new Error(`no ${what}`);
    return `${what} ok`;
  };
  const ended = await flowFor(kind, 'first')(undefined, { context: { call } }).then(
    (output): Ended => ({ output }),
    (error: Error): Ended => ({ error: error.message }),
  );
  return { calls, ended };
}

const count = (calls: readonly string[], what: string) => calls.filter((call) => call === what).length;
/** What was done, and is not undone. */
const leftOver = (calls: readonly string[], refuses?: string) =>
  [...new Set(calls)].filter(
    (what) =>
      what !== refuses && calls.includes(what) && count(calls, `undo ${what}`) === 0 && !what.startsWith('undo '),
  );

/** The same on every platform unless overridden. */
const usual: Record<string, Limit> = {
  'code-change.add-unreached': 'carries on',
};

const changeLabels: Record<ChangeId, { title: string; rowLabel: string }> = {
  'add-unreached': {
    title: 'add unreached step after completed steps',
    rowLabel: 'Code change: add unreached step',
  },
  'rename-done': {
    title: 'rename a completed step',
    rowLabel: 'Code change: rename completed step',
  },
  'insert-before-done': {
    title: 'insert a step before completed steps',
    rowLabel: 'Code change: insert before completed step',
  },
  'remove-done': {
    title: 'remove a completed step',
    rowLabel: 'Code change: remove completed step',
  },
  'reorder-done': {
    title: 'reorder completed steps',
    rowLabel: 'Code change: reorder completed steps',
  },
  'move-into-subflow': {
    title: 'move a completed step into a sub-flow',
    rowLabel: 'Code change: move step into sub-flow',
  },
};

const slug = (text: string) => text.replaceAll(' ', '-');

export function testPlatform(name: string, open: () => Promise<Platform>, expected: Expected = {}) {
  const { limits = {}, patience = 15_000, waits = 4000, skip = [] } = expected;
  const world = new World();
  let platform: Platform;
  let app: App | undefined;
  let settings: AppSettings;
  let starting: Promise<unknown> = Promise.resolve();
  let nextRun = 0;
  const results: TestResult[] = [];

  /** Starts the app again, maybe with other code. Resolves when it answers. */
  const restart = async (next: Partial<AppSettings> = {}) => {
    settings = { ...settings, ...next };
    const old = app && app.kill(); // at once: a dead app must not do anything more
    starting = Promise.all([starting, old]).then(() => void (app = platform.startApp(settings)));
    await starting;
    await app!.ready.catch(() => {}); // it may have been killed again
  };

  const resolveLimit = (id: string): Limit => {
    if (Object.hasOwn(limits, id)) return limits[id]!;
    const fromLimits = Object.entries(limits).find(([part]) => id.includes(part));
    if (fromLimits) return fromLimits[1];
    return usual[id] ?? 'right';
  };

  const test = (id: string, row: string, rowLabel: string, title: string, run: () => Promise<string>) => {
    const limit = resolveLimit(id);
    const limitLabel = formatLimit(limit);
    const skipped = skip.some((pattern) => pattern.test(id));
    const displayTitle = limitLabel === 'right' ? title : `${title} [expected: ${limitLabel}]`;

    const index = results.length;
    results.push({ id, row, rowLabel, title, status: 'skip', expected: limitLabel });

    it(displayTitle, { skip: skipped }, async () => {
      let verdict: string | undefined;
      try {
        verdict = await run();
        if (process.env.SHOW_ALL) console.log(`${id} (${title}): ${verdict}`);
        assertLimit(verdict, limit);
        results[index] = { id, row, rowLabel, title, status: 'pass', expected: limitLabel, actual: verdict };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results[index] = {
          id,
          row,
          rowLabel,
          title,
          status: 'fail',
          expected: limitLabel,
          ...(verdict !== undefined && { actual: verdict }),
          error: message,
        };
        throw error;
      }
    });
  };

  const begin = (kind: string, plan: Plan): Start => {
    const run = { id: `${kind}-${++nextRun}-${Date.now()}`, kind };
    world.plan(run.id, plan);
    return run;
  };
  const end = (run: Start, ms = patience) => until('the end', () => platform.ended(run), ms).catch(() => undefined);
  const waitForDeaths = (run: Start, deaths: number) =>
    until('the crash', async () => (world.deathsOf(run.id) >= deaths ? true : undefined));

  describe(name, () => {
    before(async () => {
      platform = await open();
      settings = { WORLD: await world.open(), DEPLOYED: 'first' };
      world.killApp = () => void restart();
      await restart();
    });
    after(async () => {
      try {
        await starting;
        if (app) await app.kill();
        await platform?.close();
      } finally {
        world.close();
        if (process.env.REPORT_FILE) {
          const report: PlatformReport = { platform: name, results };
          mkdirSync(dirname(process.env.REPORT_FILE), { recursive: true });
          writeFileSync(process.env.REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`);
        }
      }
    });

    describe('Crash recovery & rollback', () => {
      const points = (calls: string[]) => calls.flatMap((what): KillPoint[] => [`before ${what}`, `after ${what}`]);
      const order = ['reserve', 'charge', 'ship'];
      const tripSteps = ['seat', 'bag', 'room', 'breakfast', 'charge', 'ship'];
      const cases: [string, string | undefined, readonly KillPoint[]][] = [
        ['order', undefined, []],
        ['order', 'ship', []],
        ...points(order).map((at) => ['order', undefined, [at]] as [string, undefined, KillPoint[]]),
        ...points(['ship', 'undo charge', 'undo reserve']).map(
          (at) => ['order', 'ship', [at]] as [string, string, KillPoint[]],
        ),
        ['order', 'ship', ['after charge', 'after undo charge', 'before undo reserve']],
        ['trip', undefined, []],
        ...points(tripSteps).map((at) => ['trip', undefined, [at]] as [string, undefined, KillPoint[]]),
        ['trip', 'breakfast', []],
        ...points(['breakfast', 'undo bag', 'undo seat', 'undo room']).map(
          (at) => ['trip', 'breakfast', [at]] as [string, string, KillPoint[]],
        ),
      ];
      for (const [kind, refuses, killAt] of cases) {
        const isOrder = kind === 'order';
        const row = isOrder ? 'crash.order' : 'crash.trip';
        const rowLabel = isOrder ? 'Sequential crash recovery (order)' : 'Parallel crash recovery (trip)';
        const failPart = refuses ? `.fail-at-${slug(refuses)}` : '';
        const killPart =
          killAt.length === 0 ? 'baseline' : killAt.length > 1 ? 'multi-crash' : slug(killAt[0]!);
        const id = `crash.${kind}${failPart}.${killPart}`;
        const flowDesc = `${isOrder ? 'sequential' : 'parallel'} ${kind}${refuses ? ` (fails at ${refuses})` : ''}`;
        const killDesc =
          killAt.length === 0
            ? refuses
              ? 'rolls back without crashes'
              : 'completes without crashes'
            : killAt.length > 1
              ? `crashes ${killAt.join(', ')}`
              : `crash ${killAt[0]}`;
        const title = `${flowDesc}: ${killDesc}`;

        test(id, row, rowLabel, title, async () => {
          const plain = await runPlainly(kind, refuses);
          const run = begin(kind, { killAt, ...(refuses && { refuses }) });
          await platform.start(run).catch(() => {}); // it may have been killed before it could answer
          const ended = await end(run);
          const calls = world.callsOf(run.id);
          const story = `: ${calls.join(', ')}`;
          if (world.deathsOf(run.id) !== killAt.length) return `was not killed${story}`;
          if (!ended) return `stays open${story}`;
          if ('output' in plain.ended !== 'output' in ended) return `ends with ${JSON.stringify(ended)}${story}`;
          if ('output' in ended && 'output' in plain.ended && ended.output !== plain.ended.output)
            return `ends with ${ended.output}`;
          if ('error' in ended && !ended.error.includes(`no ${refuses}`)) return `ends with ${ended.error}${story}`;
          const skipped = plain.calls.filter((what) => !calls.includes(what));
          if (skipped.length) return `skips ${skipped.sort().join(', ')}`;
          const repeated = [...new Set(calls)].filter((what) => count(calls, what) > 1);
          // Only what was done but not saved yet may run again. In a trip, that can be one step of each flow
          const unsaved = killAt.filter((at) => at.startsWith('after ')).map((at) => at.slice(6));
          const needless = repeated.filter((what) => !unsaved.includes(what));
          if (needless.length > (kind === 'trip' && killAt.length ? 1 : 0))
            return `repeats ${needless.sort().join(', ')}`;
          return 'right';
        });
      }
    });

    describe('Rollback stays failed if failing step recovers', () => {
      // Others were undone because of the failure, so the run has to stay failed
      const row = 'sticky-failure';
      const rowLabel = 'Rollback stays failed if failing step recovers';
      for (const at of [
        'before undo charge',
        'after undo charge',
        'before undo reserve',
        'after undo reserve',
      ] as const) {
        test(
          `sticky-failure.${slug(at)}`,
          row,
          rowLabel,
          `order: crash ${at} — stays failed and finishes rollback`,
          async () => {
            const run = begin('order', { refuses: 'ship', recovers: true, killAt: [at] });
            await platform.start(run).catch(() => {});
            const ended = await end(run);
            const calls = world.callsOf(run.id);
            if (!ended) return 'stays open';
            if ('output' in ended) return `ends with ${ended.output}: ${calls.join(', ')}`;
            const left = leftOver(calls, 'ship');
            return left.length ? `never undoes ${left.join(', ')}` : count(calls, 'ship') > 1 ? 'repeats ship' : 'right';
          },
        );
      }
    });

    describe('In-flight code changes (replay safety)', () => {
      for (const change of Object.keys(changes) as ChangeId[]) {
        const id = `code-change.${change}`;
        const { title, rowLabel } = changeLabels[change];
        test(id, id, rowLabel, title, async () => {
          await restart({ DEPLOYED: 'first' });
          const run = begin('order', { refuses: 'ship', killAt: ['before ship'] });
          let before = 0;
          world.killApp = () => {
            before = world.callsOf(run.id).length;
            void restart({ DEPLOYED: change });
          };
          try {
            await platform.start(run).catch(() => {});
            await waitForDeaths(run, 1);
            await app!.ready.catch(() => {});
            const ended = await end(run, waits);
            const calls = world.callsOf(run.id);
            if (calls.length === before) return ended ? 'stops' : 'waits';
            const repeated = [...new Set(calls)].filter((what) => count(calls, what) > 1);
            const left = leftOver(calls, 'ship').filter((what) => !['check', 'pack'].includes(what));
            const wrong = [
              ...(repeated.length ? [`repeats ${repeated.join(', ')}`] : []),
              ...(left.length ? [`never undoes ${left.join(', ')}`] : []),
              ...(ended ? [] : ['stays open']),
            ];
            if (wrong.length) return wrong.join(' and ');
            if (!calls.slice(before).includes('ship')) return 'undoes it all';
            return 'carries on';
          } finally {
            world.killApp = () => void restart();
          }
        });
      }
    });

    describe('Concurrency & deduplication', () => {
      before(() => restart({ DEPLOYED: 'first' }));
      const judge = async (run: Start, allowed: string[] = []) => {
        const ended = await end(run);
        await sleep(300);
        const calls = world.callsOf(run.id);
        const twice = [...new Set(calls)].filter((what) => count(calls, what) > 1 && !allowed.includes(what));
        if (!ended) return `stays open: ${calls.join(', ')}`;
        return twice.length
          ? `runs ${twice.join(', ')} twice`
          : 'output' in ended
            ? 'right'
            : `ends with ${ended.error}`;
      };
      test(
        'concurrency.started-twice',
        'concurrency.started-twice',
        'Concurrency: same run started twice',
        'same run ID started twice concurrently',
        async () => {
          const run = begin('order', { slow: 'charge' });
          await Promise.allSettled([platform.start(run), platform.start(run)]);
          return judge(run);
        },
      );
      test(
        'concurrency.two-workers',
        'concurrency.two-workers',
        'Concurrency: two workers resume same run',
        'two workers resume the same interrupted run',
        async () => {
          if (!platform.startSecondApp) return 'right'; // the platform decides which app gets it
          const run = begin('order', { killAt: ['before charge'], slow: 'charge' });
          let second: App | undefined;
          world.killApp = () => {
            void restart();
            second = platform.startSecondApp!(settings);
          };
          try {
            await platform.start(run).catch(() => {});
            await waitForDeaths(run, 1);
            return await judge(run);
          } finally {
            world.killApp = () => void restart();
            if (second) await second.kill();
          }
        },
      );
    });

    describe('Cancellation & rollback', () => {
      before(() => restart({ DEPLOYED: 'first' }));
      const judge = async (run: Start) => {
        await end(run);
        await sleep(1200);
        const calls = world.callsOf(run.id);
        const left = leftOver(calls, 'ship');
        return left.length ? `never undoes ${left.join(', ')}` : 'right';
      };
      test(
        'cancel.signal-while-down',
        'cancel.signal-while-down',
        'Cancel: via AbortSignal while worker is down',
        'cancel via AbortSignal while worker is down',
        async () => {
          const run = begin('order', { killAt: ['before ship'] });
          world.killApp = () => {
            world.cancelled.add(run.id);
            void restart();
          };
          try {
            await platform.start(run).catch(() => {});
            await waitForDeaths(run, 1);
            return await judge(run);
          } finally {
            world.killApp = () => void restart();
          }
        },
      );
      test(
        'cancel.platform-api',
        'cancel.platform-api',
        'Cancel: via platform API while step runs',
        'cancel via platform API while step is running',
        async () => {
          if (!platform.cancel) return 'the platform has nothing for it';
          const run = begin('order', { slow: 'ship' });
          void platform.start(run).catch(() => {});
          await until('ship', async () => (world.asked.includes(`${run.id} ship`) ? true : undefined));
          await platform.cancel(run);
          return judge(run);
        },
      );
    });
  });
}
