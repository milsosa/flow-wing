import type { FlowError } from '../errors.ts';
import type { Hooks } from './hooks.ts';
import type { NoPlugins, Plugins } from './plugin.ts';

/** How a step runs. Given with `run` for one call, with a flow for all of it, or to `createFlow` as the default of every step. */
export interface StepOptions {
  /** How many milliseconds one try may take. `false` turns off a default. */
  readonly timeout?: number | false;
  /** When to run the step again after it failed or took too long. Only for steps that are safe to repeat.
   * `false` turns off what the flow was made with. */
  readonly retry?: RetryOptions | RetryFunction | false;
}

/** What `createFlow` sets for all the flows that it makes. */
export interface FlowDefaults<Given extends Plugins = NoPlugins> extends StepOptions {
  /** Told about every run of these flows, together with the hooks that a run is given. */
  readonly hooks?: Hooks | readonly Hooks[];
  /**
   * Each one adds an option to `run` and `flow`, by the name that it gets here. Experimental.
   * @example plugins: { lock: locks(redis) } // and then: run(charge, order, { lock: ({ account }) => account })
   */
  readonly plugins?: Given & { readonly timeout?: never; readonly retry?: never; readonly meta?: never };
}

/** Decides after each failure: returns how many milliseconds to wait before the next try, or `false` to give up. */
export type RetryFunction = (error: FlowError, failures: number) => number | false;

export interface RetryOptions {
  /** How many times to run the step at most, counting the first. */
  readonly attempts: number;
  /** Milliseconds to wait after the first failure, 200 by default. Or a function of how many tries have failed. */
  readonly delay?: number | ((failures: number) => number);
  /**
   * `exponential`, the default, doubles the wait after each failure, up to 30 seconds. Half of it is random, so that callers
   * that failed together don't come back together. `constant` always waits for `delay`.
   */
  readonly backoff?: 'exponential' | 'constant';
  /** Decides whether a failure is worth another try. Every failure is, by default. */
  readonly shouldRetry?: (error: FlowError) => boolean;
}

/** The options of `each`. `timeout` and `retry` count for every item on its own. */
export interface EachOptions extends StepOptions {
  /** How many items may run at once. Unlimited by default. */
  readonly concurrency?: number;
}

/** What `asResult` turns the outcome of a step into. */
export type Result<Out> =
  | { readonly ok: true; readonly value: Out }
  | { readonly ok: false; readonly error: FlowError };
