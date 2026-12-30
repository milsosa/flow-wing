// A prototype of durable flows, built only on the public `Engine`. If the process dies, start the run again with the same id:
// it carries on where it stopped, because the answers of the steps that were done are saved.
import { FlowError } from '../../src/index.ts';
import type { Engine, RunOptions } from '../../src/index.ts';

/** Where the answers are kept. Write one of these to use another database. */
export interface Store {
  /** Every answer saved for this run, by step. */
  load(runId: string): Promise<ReadonlyMap<string, string>>;
  /** Resolves once the answer would survive a crash. */
  save(runId: string, step: string, answer: string): Promise<void>;
}

/** How one step ended. The input is there to notice that the flow, or its input, changed since. */
type Answer = { readonly input?: string } & (
  | { readonly ok: true; readonly value?: unknown }
  | { readonly ok: false; readonly error: unknown }
);

/**
 * Makes a flow durable. The run id says which run to start or carry on, such as an order id.
 * @example await durable(placeOrder, store)('order-1', order, { context })
 */
export function durable<In, Out, Context>(
  flow: (input: In, options: RunOptions<Context>) => Promise<Out>,
  store: Store,
) {
  return async (runId: string, input: In, options: Omit<RunOptions<Context>, 'engine'>): Promise<Out> => {
    const saved = await store.load(runId);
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
      async run({ path, input: stepInput }, execute) {
        stopIfItFailed();
        path.forEach((_, i) => i > 0 && parents.add(path.slice(0, i).join(' > ')));

        // The same step can run more than once, for example in a loop.
        const step = path.join(' > ');
        const call = (calls.get(step) ?? 0) + 1;
        calls.set(step, call);
        const key = call === 1 ? step : `${step} #${call}`;
        const asked = await orStop(() => JSON.stringify(stepInput));

        const found = saved.get(key);
        if (found !== undefined) {
          const answer = JSON.parse(found, reviveErrors) as Answer;
          if (answer.input !== asked)
            return orStop(() => {
              throw new Error(`"${key}" got another input in the earlier run ${runId}`);
            });
          if (answer.ok) return answer.value;
          throw answer.error;
        }

        const answer = await execute().then(
          (value): Answer => ({ input: asked, ok: true, value }),
          (error: unknown): Answer => ({ input: asked, ok: false, error }),
        );
        stopIfItFailed();
        // A step that ran other steps isn't saved. It runs again, and finds the answers of those steps.
        if (!parents.has(step)) await orStop(() => store.save(runId, key, JSON.stringify(answer, describeErrors)));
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
