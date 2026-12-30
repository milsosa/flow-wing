// The small flows behind docs/motion. Each one runs for real, and is drawn as an animation for the README.
import { durable } from '../../examples/durable/durable.ts';
import { inMemory } from '../../examples/durable/stores.ts';
import { all, each, flow, retry, timeout } from '../../src/index.ts';
import { draw, Film } from './film.ts';

const film = (run: (film: Film) => Promise<unknown>) => {
  const made = new Film();
  return made.record(() => run(made));
};

/** The pictures by file name. Each function returns an SVG. */
export const motion: Record<string, () => Promise<string>> = {
  async pipe() {
    const made = await film(({ step }) =>
      flow<number>()
        .pipe(step('double', 400, (n: number) => n * 2))
        .pipe(step('addOne', 400, (n: unknown) => Number(n) + 1))
        .pipe(step('toText', 400, (n) => `"${n}"`))(3),
    );
    const says = 'Each step gets the answer of the one before it. This run started with 3.';
    return draw(made, { code: 'flow().pipe(double).pipe(addOne).pipe(toText)', says });
  },

  async all() {
    const made = await film(({ step }) =>
      flow()
        .pipe(
          all({
            user: step('user', 500, () => 'Ana'),
            posts: step('posts', 1100, () => '12'),
            plan: step('plan', 300, () => 'Pro'),
          }),
        )
        .pipe(step('greet', 400, () => 'Hi Ana'))(),
    );
    const says = 'They all start at once. The next step waits for the slowest.';
    return draw(made, { code: 'flow().pipe(all({ user, posts, plan })).pipe(greet)', says });
  },

  async each() {
    const times = [600, 300, 500, 400, 300];
    const made = await film(({ step }) =>
      flow<number[]>().pipe(
        each((item, scope) => step(`photo ${item}`, times[item - 1]!, () => '✓')(item, scope), { concurrency: 2 }),
      )([1, 2, 3, 4, 5]),
    );
    const says = 'Two at a time: when one is done, the next one starts.';
    return draw(made, { code: 'each(resize, { concurrency: 2 })', says });
  },

  async retry() {
    const tries = [5000, 400, 500];
    let failures = 0;
    const made = await film(({ step }) => {
      const callBank = step(
        'callBank',
        () => tries[failures]!,
        () => (++failures === 2 ? new Error('busy') : 'paid'),
      );
      const counted: typeof callBank = async (input, scope) => {
        const before = failures;
        try {
          return await callBank(input, scope);
        } catch (error) {
          failures = before + 1;
          throw error;
        }
      };
      return flow()
        .pipe(retry(timeout(counted, 1000), { attempts: 3, delay: 300 }))
        .pipe(step('sendReceipt', 400, () => 'sent'))();
    });
    const says = 'The first try takes too long, the second fails, the third works. The flow only sees the answer.';
    return draw(made, { code: 'retry(timeout(callBank, 1000), { attempts: 3, delay: 300 })', says });
  },

  async rollback() {
    const made = await film(({ step }) =>
      flow('order')
        .also(
          step('reserve', 400, () => 'reserved'),
          { undo: step('reserve', 400, () => 'released', 'undo') },
        )
        .also(
          step('charge', 500, () => 'charged'),
          { undo: step('charge', 400, () => 'refunded', 'undo') },
        )
        .also(step('ship', 500, () => new Error('no courier')))()
        .catch(() => {}),
    );
    const says = 'Shipping fails, so the flow undoes the newest step first, and only then rejects.';
    const code = '.also(reserve, { undo: release }).also(charge, { undo: refund }).also(ship)';
    return draw(made, { code, says });
  },

  async durable() {
    const store = inMemory();
    const made = await film(async (film) => {
      const order = flow('order')
        .also(
          'reserve',
          film.step('reserve', 400, () => 'reserved'),
        )
        .also(
          'charge',
          film.step('charge', 500, () => 'charged'),
        )
        .also(
          'ship',
          film.step('ship', 600, () => 'shipped'),
        );
      const start = () => durable(order, store)('order-1', undefined, { context: {} });

      void start();
      await new Promise((resolve) => setTimeout(resolve, 1250));
      film.crash('ship', 900, 'the process dies');

      await new Promise((resolve) => setTimeout(resolve, 600));
      film.restart();
      for (const step of (await store.load('order-1')).keys()) film.saved(step.replace('order > ', ''), 'saved');
      await start();
    });
    const says = 'A new process finds the saved answers, and carries on with the step that was cut off.';
    return draw(made, { code: "durable(order, store)('order-1', input)", says });
  },
};
