import { assertStep, createRun, FlowError, named, runStep } from './run.ts';
import type { Run, Step, StepFn } from './run.ts';

export interface Concurrency {
  /** How many steps may run at once. Unlimited by default. */
  readonly concurrency?: number;
}

/** A tuple or an object of steps that take the same input. */
export type Steps<In, Out, Context> = { [Key in keyof Out]: StepFn<In, Out[Key], Context> };

/** What a tuple or an object of steps resolves to. */
export type Results<Out> = { [Key in keyof Out]: Awaited<Out[Key]> };

export type Attempt<Out> =
  | { readonly ok: true; readonly value: Out }
  | { readonly ok: false; readonly error: FlowError };

function parseConcurrency({ concurrency = Infinity }: Concurrency): number {
  if (concurrency !== Infinity && !(Number.isInteger(concurrency) && concurrency > 0)) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
  return concurrency;
}

/** Runs `job` for every index. The first failure aborts the others and is the one reported. */
async function pool<Context>(
  size: number,
  concurrency: number,
  run: Run<Context>,
  job: (index: number, run: Run<Context>) => Promise<void>,
): Promise<void> {
  const controller = new AbortController();
  const signal = AbortSignal.any([run.signal, controller.signal]);
  const childRun = createRun(run.context, signal, run.path);
  let next = 0;
  let failure: { error: unknown } | undefined;

  const worker = async () => {
    while (next < size && !failure) {
      try {
        await job(next++, childRun);
      } catch (error) {
        // Remember the failure before aborting: siblings then reject too, and could get there first.
        failure ??= { error };
        controller.abort(error);
        throw failure.error;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, size) }, worker));
}

/**
 * Gives the same input to every step, runs them concurrently, and collects the results
 * in the shape the steps came in: a tuple or an object.
 */
export function all<In, Out extends unknown[] | [] | Record<string, unknown>, Context>(
  steps: Steps<In, Out, Context>,
  options: Concurrency = {},
): Step<In, Results<Out>, Context> {
  const concurrency = parseConcurrency(options);
  const entries = Object.entries(steps) as [string, StepFn<In, unknown, Context>][];
  const isList = Array.isArray(steps);
  const labels = entries.map(([key]) => (isList ? `[${key}]` : key));
  entries.forEach(([, step], i) => assertStep(step, labels[i]!));

  return named('all', async (input, run) => {
    const results: unknown[] = new Array(entries.length);
    await pool(entries.length, concurrency, run, async (i, childRun) => {
      results[i] = await runStep(entries[i]![1], input, childRun, labels[i]!);
    });
    return (isList ? results : Object.fromEntries(entries.map(([key], i) => [key, results[i]]))) as Results<Out>;
  });
}

/** Runs one step for every item of an array, concurrently, and keeps the order. */
export function each<Item, Out, Context>(
  step: StepFn<Item, Out, Context>,
  options: Concurrency = {},
): Step<readonly Item[], Awaited<Out>[], Context> {
  const concurrency = parseConcurrency(options);
  assertStep(step, 'each');

  return named('each', async (items, run) => {
    const results: Awaited<Out>[] = new Array(items.length);
    await pool(items.length, concurrency, run, async (i, childRun) => {
      results[i] = await runStep(step, items[i]!, childRun, `[${i}]`);
    });
    return results;
  });
}

/** Turns a step's failure into a value, so the flow carries on. Cancelling the run still stops it. */
export function attempt<In, Out, Context>(step: StepFn<In, Out, Context>): Step<In, Attempt<Awaited<Out>>, Context> {
  assertStep(step, 'attempt');
  const label = step.name || 'attempt';

  return named('attempt', async (input, run) => {
    try {
      return { ok: true, value: await runStep(step, input, run, label) };
    } catch (error) {
      run.signal.throwIfAborted();
      return { ok: false, error: error as FlowError };
    }
  });
}
