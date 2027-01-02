// AWS's own simulator of durable functions, which runs in the process of the tests. So nothing is really killed here: a dead app
// never goes on with what it was doing, and its invocation ends without an answer.
import { withDurableExecution } from '@aws/durable-execution-sdk-js';
import { LocalDurableTestRunner } from '@aws/durable-execution-sdk-js-testing';
import type { App, Ended } from '../../shared/platform.ts';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';
import { testPlatform } from '../../shared/tests.ts';

interface Life {
  readonly settings: AppSettings;
  readonly death: Promise<void>;
  dead: boolean;
}

testPlatform(
  'AWS durable functions, their local simulator',
  async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: false });
    const runs = new Map<string, { runner: LocalDurableTestRunner; ended?: Ended }>();
    let life: Life;
    const never = new Promise<never>(() => {});

    const start = async (run: Start) => {
      if (runs.has(run.id)) return; // on AWS, the name of the execution does this
      const handler = (...[event, context]: Parameters<ReturnType<typeof withDurableExecution>>) => {
        const mine = life;
        const answer = withDurableExecution((input: Start, durable) =>
          runFlow(input, mine.settings, {
            id: input.id,
            record: ({ name }, work) =>
              mine.dead ? never : durable.step(name, async () => work().then((record) => (mine.dead ? never : record))),
          }),
        )(event, context);
        return Promise.race([answer, mine.death.then(() => ({ Status: 'PENDING' }) as Awaited<typeof answer>)]);
      };
      const runner = new LocalDurableTestRunner({
        handlerFunction: handler as ReturnType<typeof withDurableExecution>,
      });
      const state: { runner: LocalDurableTestRunner; ended?: Ended } = { runner };
      runs.set(run.id, state);
      void runner.run({ payload: run }).then(
        (result) => {
          state.ended =
            result.getStatus() === 'SUCCEEDED'
              ? { output: String(result.getResult()) }
              : { error: String(result.getError().errorMessage) };
        },
        (error: Error) => (state.ended = { error: error.message }),
      );
    };
    const open = () => [...runs.values()].filter(({ ended }) => !ended).map(({ runner }) => runner);
    return {
      startApp(settings): App {
        const { promise: death, resolve: die } = Promise.withResolvers<void>();
        const mine: Life = { settings, death, dead: false };
        life = mine;
        return {
          ready: Promise.all(open().map((runner) => runner.resumeExecution())),
          async kill() {
            mine.dead = true;
            const paused = Promise.all(open().map((runner) => runner.pauseExecution()));
            die();
            await paused;
          },
        };
      },
      start,
      ended: async ({ id }) => runs.get(id)?.ended,
      close: () => LocalDurableTestRunner.teardownTestEnvironment(),
    };
  },
  {
    limits: {
      // Shipping had begun, so for AWS that step was reached. It notices only after it has run the new one
      'code-change.add-unreached': 'never undoes reserve, charge',
      'code-change.': 'stops', // it compares the name and the place of each step
      'crash.trip.after-ship': { match: /^ends with .*Non-deterministic/, label: 'non-deterministic' },
    },
    skip: [
      // The simulator has nothing for these
      /^concurrency\.started-twice$/,
      /^concurrency\.two-workers$/,
      /^cancel\.platform-api$/,
      // The steps of two flows at once come back in another order after a crash, and AWS stops the run then. How it ends depends on
      // how fast each step is, so only one of these is tested
      /^crash\.trip\.(?!baseline$|after-ship$|fail-at-breakfast\.baseline$)/,
    ],
  },
);
