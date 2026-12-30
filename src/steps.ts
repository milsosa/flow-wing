import { builtIn, callStep, createScope, FlowError, withUndoErrors } from './run.ts';
import type { Scope, Step } from './run.ts';

export interface Concurrency {
  /** How many steps may run at once. Unlimited by default. */
  readonly concurrency?: number;
}

export type Attempt<Out> =
  | { readonly ok: true; readonly value: Out }
  | { readonly ok: false; readonly error: FlowError };

/**
 * Gives the same input to every step, runs them concurrently, and collects the results by key.
 * @example flow<string>().pipe(all({ user: loadUser, posts: loadPosts })) // resolves to { user, posts }
 */
export function all<In, Out extends Record<string, unknown>, Context>(
  steps: { [Key in keyof Out]: Step<In, Out[Key], Context> },
  options?: Concurrency,
): Step<In, Promise<{ [Key in keyof Out]: Awaited<Out[Key]> }>, Context> {
  const entries = Object.entries<Step<In, Out[keyof Out], Context>>(steps);
  const mapConcurrently = createMapper(options);

  return builtIn('all', async (input, scope) => {
    const results = await mapConcurrently(entries, scope, async ([key, step], childScope) => [
      key,
      await callStep(step, input, childScope, key),
    ]);
    return Object.fromEntries(results);
  });
}

/**
 * Runs one step for every item of an array, concurrently, and keeps the order.
 * @example flow<string[]>().pipe(each(loadUser, { concurrency: 5 })) // resolves to User[]
 */
export function each<Item, Out, Context>(
  step: Step<Item, Out, Context>,
  options?: Concurrency,
): Step<readonly Item[], Promise<Awaited<Out>[]>, Context> {
  const mapConcurrently = createMapper(options);

  return builtIn('each', (items, scope) =>
    mapConcurrently(items, scope, (item, childScope, index) => callStep(step, item, childScope, `[${index}]`)),
  );
}

/**
 * Changes how a step runs, without adding a step: the result has the step's name, and paths and hooks only show the step.
 * `attempt`, `retry` and `timeout` are made with it, and so can your own.
 *
 * `call()` runs the step with the same input, as often as you like or not at all. Give it a signal if the step should be able
 * to stop earlier than the run does.
 * @example
 * const cached = <Out>(step: Step<string, Out>, cache: Map<string, Awaited<Out>>) =>
 *   wrap(step, async (key, _, call) => {
 *     if (!cache.has(key)) cache.set(key, await call());
 *     return cache.get(key)!;
 *   });
 */
export function wrap<In, Out, Result, Context>(
  step: Step<In, Out, Context>,
  around: (input: In, scope: Scope<Context>, call: (signal?: AbortSignal) => Promise<Awaited<Out>>) => Promise<Result>,
): Step<In, Promise<Result>, Context> {
  const wrapped: Step<In, Promise<Result>, Context> = (input, scope) =>
    around(input, scope, (extra) => {
      // Without a name, it runs as a part of this step.
      const inside: typeof step = (_, insideScope) => {
        const signal = extra ? AbortSignal.any([insideScope.signal, extra]) : insideScope.signal;
        return callStep(step, input, createScope({ ...insideScope, signal }), '') as Out;
      };
      return scope.run(builtIn('', inside), input);
    });
  return Object.defineProperty(wrapped, 'name', { value: step.name });
}

/**
 * Turns a step's failure into a value, so the flow carries on. Cancelling the run still stops it.
 * @example flow<string>().pipe(attempt(loadUser)).pipe((result) => (result.ok ? result.value : guest))
 */
export function attempt<In, Out, Context>(
  step: Step<In, Out, Context>,
): Step<In, Promise<Attempt<Awaited<Out>>>, Context> {
  return wrap(step, async (_, scope, call) => {
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      if (scope.signal.aborted) throw error;
      return { ok: false, error: error as FlowError };
    }
  });
}

export interface Retry {
  /** How many times to run the step at most, counting the first. */
  readonly attempts: number;
  /** Milliseconds to wait before the next attempt, or a function of how many have failed. */
  readonly delay?: number | ((failures: number) => number);
  /** Decides whether a failure is worth another attempt. Every failure is, by default. */
  readonly when?: (error: FlowError) => boolean;
}

/**
 * Runs a step again when it fails. Gives up with the last error, or when an undo failed. Cancelling the run stops it.
 * @example retry(callBank, { attempts: 3, delay: 200, when: ({ cause }) => cause instanceof BankTimeout })
 */
export function retry<In, Out, Context>(
  step: Step<In, Out, Context>,
  { attempts, delay = 0, when = () => true }: Retry,
): Step<In, Promise<Awaited<Out>>, Context> {
  assertPositiveInteger('attempts', attempts);

  return wrap(step, async (_, scope, call): Promise<Awaited<Out>> => {
    for (let failures = 1; ; failures++) {
      try {
        return await call();
      } catch (error) {
        const { undoErrors } = error as FlowError;
        // After a failed undo, another try could do the same work twice.
        if (scope.signal.aborted || failures === attempts || undoErrors.length > 0) throw error;
        if (!when(error as FlowError)) throw error;
      }
      await sleep(typeof delay === 'number' ? delay : delay(failures), scope.signal);
    }
  });
}

/**
 * Fails a step that takes longer than `ms`, without cancelling the rest of the run.
 * @example retry(timeout(callBank, 2000), { attempts: 3 })
 */
export function timeout<In, Out, Context>(
  step: Step<In, Out, Context>,
  ms: number,
): Step<In, Promise<Awaited<Out>>, Context> {
  assertPositiveInteger('ms', ms);
  assertCanWait(ms);

  return wrap(step, async (_, scope, call): Promise<Awaited<Out>> => {
    const clock = new AbortController();
    const timer = setTimeout(() => clock.abort(new DOMException(`took longer than ${ms} ms`, 'TimeoutError')), ms);
    try {
      return await call(clock.signal);
    } finally {
      clearTimeout(timer);
    }
  });
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  assertCanWait(ms);
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/** A longer timer would fire at once. */
function assertCanWait(ms: number): void {
  if (ms >= 2 ** 31) throw new RangeError(`a timer can wait for 24.8 days at most, got ${ms} ms`);
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

/** Like `Promise.all(items.map(fn))`, but limited, and the first failure aborts the rest. */
function createMapper({ concurrency = Infinity }: Concurrency = {}) {
  if (concurrency !== Infinity) assertPositiveInteger('concurrency', concurrency);

  return async <Item, Result, Context>(
    items: readonly Item[],
    scope: Scope<Context>,
    fn: (item: Item, scope: Scope<Context>, index: number) => Promise<Result>,
  ): Promise<Result[]> => {
    const siblings = new AbortController();
    const childScope = createScope({ ...scope, signal: AbortSignal.any([scope.signal, siblings.signal]) });
    const results = new Array<Result>(items.length);
    const undoErrors: FlowError[] = [];
    const queue = items.entries();

    // Workers share one queue, so each item is taken once.
    const worker = async () => {
      for (const [index, item] of queue) {
        try {
          results[index] = await fn(item, childScope, index);
        } catch (error) {
          siblings.abort(error);
          undoErrors.push(...(error as FlowError).undoErrors);
        }
        // The first failure is the reason, even if an aborted sibling gets here before it.
        siblings.signal.throwIfAborted();
      }
    };

    // Wait for every worker: a failure aborts the others, but they may still have steps to undo.
    await Promise.allSettled(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    if (siblings.signal.aborted) throw withUndoErrors(siblings.signal.reason as FlowError, undoErrors);
    return results;
  };
}
