// The tests that every platform has to pass before we say that flows work on it.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, it } from 'node:test';
import { changes, flowFor } from './flows.ts';
import { until, type App, type Ended, type Platform } from './platform.ts';
import type { AppSettings, Start } from './run-flow.ts';
import { World, type KillPoint, type Plan } from './world.ts';

export interface Expected {
  /** What a test ends with where it isn't `right`, by a part of its name. Each one is a limit of the platform or of flow-wing. */
  readonly limits?: Record<string, string | RegExp>;
  /** How long a run may take after the last crash, before it counts as still open. */
  readonly patience?: number;
  /** How long an open run may do nothing after a change of the code, before it counts as waiting. */
  readonly waits?: number;
  readonly skip?: readonly string[];
}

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

/** What a change of the code may lead to, on every platform. */
const usual = {
  'and the old version is gone': /^(stops|waits)$/,
  'a step added that the run has not reached, without a new version': 'carries on',
  'without a new version': /^(stops|waits)$/,
};

export function testPlatform(name: string, open: () => Promise<Platform>, expected: Expected = {}) {
  const { limits = {}, patience = 15_000, waits = 4000, skip = [] } = expected;
  const world = new World();
  let platform: Platform;
  let app: App | undefined;
  let settings: AppSettings;
  let starting: Promise<unknown> = Promise.resolve();
  let nextRun = 0;

  /** Starts the app again, maybe with other code. Resolves when it answers. */
  const restart = async (next: Partial<AppSettings> = {}) => {
    settings = { ...settings, ...next };
    const old = app && app.kill(); // at once: a dead app must not do anything more
    starting = Promise.all([starting, old]).then(() => void (app = platform.startApp(settings)));
    await starting;
    await app!.ready.catch(() => {}); // it may have been killed again
  };
  const test = (title: string, run: () => Promise<string>) => {
    const [, limit = 'right'] = Object.entries({ ...usual, ...limits }).find(([part]) => title.includes(part)) ?? [];
    const options = { skip: skip.some((part) => title.includes(part)) };
    it(limit === 'right' ? title : `${title}: ${limit}`, options, async () => {
      const verdict = await run();
      if (process.env.SHOW_ALL) console.log(`${title}: ${verdict}`);
      if (typeof limit === 'string') assert.equal(verdict, limit);
      else assert.match(verdict, limit);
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
      settings = { WORLD: await world.open(), DEPLOYED: 'first', GUARD: 'version' };
      world.killApp = () => void restart();
      await restart();
    });
    after(async () => {
      await starting;
      if (app) await app.kill();
      await platform.close();
      world.close();
    });

    describe('crashes', () => {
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
        const title = `${kind}${refuses ? ` that fails at ${refuses}` : ''}, ${killAt.length ? `killed ${killAt.join(' and ')}` : 'not killed'}`;
        test(title, async () => {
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

    describe('a failed step would work after the crash', () => {
      // Others were undone because of the failure, so the run has to stay failed
      for (const at of [
        'before undo charge',
        'after undo charge',
        'before undo reserve',
        'after undo reserve',
      ] as const) {
        test(`order, killed ${at}`, async () => {
          const run = begin('order', { refuses: 'ship', recovers: true, killAt: [at] });
          await platform.start(run).catch(() => {});
          const ended = await end(run);
          const calls = world.callsOf(run.id);
          if (!ended) return 'stays open';
          if ('output' in ended) return `ends with ${ended.output}: ${calls.join(', ')}`;
          const left = leftOver(calls, 'ship');
          return left.length ? `never undoes ${left.join(', ')}` : count(calls, 'ship') > 1 ? 'repeats ship' : 'right';
        });
      }
    });

    describe('the code changes while a run is open', () => {
      for (const guard of ['version', 'gone', 'places', 'none'] as const) {
        for (const change of Object.keys(changes)) {
          const how = {
            version: 'with a new version',
            gone: 'and the old version is gone',
            places: 'without a new version',
            none: 'nothing checks',
          }[guard];
          test(`${change}, ${how}`, async () => {
            await restart({ DEPLOYED: 'first', GUARD: guard });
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
              const ended = await end(run, guard === 'version' ? patience : waits);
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
              return guard === 'version' ? 'right' : 'carries on';
            } finally {
              world.killApp = () => void restart();
            }
          });
        }
      }
    });

    describe('two at once', () => {
      before(() => restart({ DEPLOYED: 'first', GUARD: 'version' }));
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
      test('the same run is started twice', async () => {
        const run = begin('order', { slow: 'charge' });
        await Promise.allSettled([platform.start(run), platform.start(run)]);
        return judge(run);
      });
      test('two apps find the same open run', async () => {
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
      });
    });

    describe('cancelled', () => {
      before(() => restart({ DEPLOYED: 'first', GUARD: 'version' }));
      const judge = async (run: Start) => {
        await end(run);
        await sleep(1200);
        const calls = world.callsOf(run.id);
        const left = leftOver(calls, 'ship');
        return left.length ? `never undoes ${left.join(', ')}` : 'right';
      };
      test('with the signal, while the app is down', async () => {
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
      });
      test('by the platform, while a step runs', async () => {
        if (!platform.cancel) return 'the platform has nothing for it';
        const run = begin('order', { slow: 'ship' });
        void platform.start(run).catch(() => {});
        await until('ship', async () => (world.asked.includes(`${run.id} ship`) ? true : undefined));
        await platform.cancel(run);
        return judge(run);
      });
    });
  });
}
