// A prototype of durable flows, built only on the public `Engine`. If the process dies, start the run again with the same id:
// it carries on where it stopped, because the answers of the steps that were done are saved.
import { FlowError } from '../../src/index.ts';
import type { Engine, RunOptions } from '../../src/index.ts';

/** Where the answers are kept. Write one of these to use another database. */
export interface Store {
  /** Every answer saved for this run, by step, in the order they were saved. */
  load(runId: string): Promise<ReadonlyMap<string, string>>;
  /** Resolves once the answer would survive a crash. */
  save(runId: string, step: string, answer: string): Promise<void>;
}

/** How one step ended. */
type Answer = {
  /** To notice that the flow, or its input, changed since. */
  readonly input?: string;
  /** How many steps had been started when this one answered. */
  readonly started: number;
} & (
  | { readonly ok: true; readonly value?: unknown }
  /** `cancelled` if something else in the flow stopped it, such as the winner of a race. */
  | { readonly ok: false; readonly error: unknown; readonly cancelled?: boolean }
);

export interface DurableOptions {
  /**
   * How long to wait, in milliseconds, for a step that was done before and isn't asked for now, because the flow changed or
   * a race was very close. Then the run carries on without it. Should be longer than the delays of `retry`.
   */
  readonly patience?: number;
}

/**
 * Makes a flow durable. The run id says which run to start or carry on, such as an order id.
 * @example await durable(placeOrder, store)('order-1', order, { context })
 */
export function durable<In, Out, Context>(
  flow: (input: In, options: RunOptions<Context>) => Promise<Out>,
  store: Store,
  { patience = 60_000 }: DurableOptions = {},
) {
  return async (runId: string, input: In, options: Omit<RunOptions<Context>, 'engine'>): Promise<Out> => {
    const saved = new Map(
      [...(await store.load(runId))].map(([step, text]) => [step, JSON.parse(text, reviveErrors) as Answer]),
    );
    const inOrder = [...saved].filter(([, answer]) => answer.ok || !answer.cancelled);
    const turns = takeTurns(
      inOrder.map(([step, { started }]) => ({ step, started })),
      patience,
    );
    const calls = new Map<string, number>();
    const parents = new Set<string>();
    const failures: unknown[] = [];
    const stopIfItFailed = () => {
      if (failures.length > 0) throw failures[0];
    };

    /** When it can't save, nothing may run any more, not even an undo: the next run wouldn't know about it. */
    const orStop = async <T>(work: () => T | Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (reason) {
        failures.push(reason);
        throw reason;
      }
    };

    const engine: Engine = {
      async run({ path, input: stepInput, signal }, execute) {
        stopIfItFailed();
        path.forEach((_, i) => i > 0 && parents.add(path.slice(0, i).join(' > ')));

        // The same step can run more than once, for example in a loop.
        const step = path.join(' > ');
        const call = (calls.get(step) ?? 0) + 1;
        calls.set(step, call);
        const key = call === 1 ? step : `${step} #${call}`;
        const asked = await orStop(() => JSON.stringify(stepInput));

        turns.start();
        const found = saved.get(key);
        if (found) {
          if (found.input !== asked)
            return orStop(() => {
              throw new Error(`"${key}" got another input in the earlier run ${runId}`);
            });
          if (found.ok || !found.cancelled) await orStop(() => turns.take(key, () => {}));
          // It was cancelled, so wait until that happens again. Failing by itself could win a race that it lost.
          else if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve));
          stopIfItFailed();
          if (found.ok) return found.value;
          throw found.error;
        }

        const answer: Omit<Answer & { ok: true }, 'started'> | Omit<Answer & { ok: false }, 'started'> =
          await execute().then(
            (value) => ({ input: asked, ok: true, value }),
            (error: unknown) => {
              const cancelled = signal.aborted && !options.signal?.aborted;
              return { input: asked, ok: false, error, ...(cancelled && { cancelled }) };
            },
          );
        stopIfItFailed();
        // A step that ran other steps isn't saved. It runs again, and finds the answers of those steps.
        if (!parents.has(step)) {
          await orStop(() =>
            turns.take(key, (started) => {
              stopIfItFailed();
              const complete: Answer = { ...answer, started };
              return store.save(runId, key, JSON.stringify(complete, describeErrors));
            }),
          );
        }
        if (answer.ok) return answer.value;
        throw answer.error;
      },
    };

    const result = await flow(input, { ...options, engine }).catch((error: unknown) => {
      stopIfItFailed();
      throw error;
    });
    stopIfItFailed();
    return result;
  };
}

/**
 * Lets steps answer one at a time: first the earlier ones, as they did in the earlier run, and then the others. That way a race
 * has the same winner again. An answer also waits until as many steps have started as had then, so that the flow is just as far.
 */
function takeTurns(earlier: { readonly step: string; readonly started: number }[], patience: number) {
  const waiting = new Map<string, () => void>();
  let started = 0;
  let free = true;
  let timer: NodeJS.Timeout | undefined;

  const next = () => {
    if (!free || waiting.size === 0) return;
    clearTimeout(timer);
    const [first = { step: waiting.keys().next().value!, started: 0 }] = earlier;
    const go = waiting.get(first.step);
    if (!go || started < first.started) {
      timer = setTimeout(skip, patience);
      return;
    }
    free = false;
    waiting.delete(first.step);
    earlier.shift();
    go();
  };
  /** Gives up on the earlier steps that nobody asks for. */
  const skip = () => {
    const asked = earlier.findIndex(({ step }) => waiting.has(step));
    const skipped = earlier.splice(0, asked < 0 ? Infinity : asked);
    // It was asked for, so only the number of started steps was in the way.
    if (skipped.length === 0) earlier[0] = { ...earlier[0]!, started: 0 };
    next();
  };

  return {
    start() {
      started++;
      next();
    },
    async take<T>(step: string, work: (started: number) => T | Promise<T>): Promise<T> {
      await new Promise<void>((resolve) => {
        waiting.set(step, resolve);
        next();
      });
      try {
        return await work(started);
      } finally {
        // Give the flow the time to do what follows from this answer.
        setImmediate(() => {
          free = true;
          next();
        });
      }
    },
  };
}

/** JSON drops errors. Restored ones keep their name and message, but not their class: match on `name`, not `instanceof`. */
function describeErrors(_: string, value: unknown): unknown {
  if (value instanceof FlowError)
    return { $error: 'FlowError', path: value.path, cause: value.cause, undoErrors: value.undoErrors };
  if (!(value instanceof Error)) return value;
  return { $error: value.name === 'Error' ? value.constructor.name : value.name, message: value.message };
}

function reviveErrors(_: string, value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('$error' in value)) return value;
  const { $error, message, path, cause, undoErrors } = value as { $error: string; message: string } & FlowError;
  if ($error === 'FlowError') return new FlowError(path, cause, undoErrors);
  return Object.assign(new Error(message), { name: $error });
}
