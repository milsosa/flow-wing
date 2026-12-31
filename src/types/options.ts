import type { FlowError } from '../errors.ts';

/** The options of `all` and `each`. */
export interface ConcurrencyOptions {
  /** How many steps may run at once. Unlimited by default. */
  readonly concurrency?: number;
}

/** What `asResult` turns the outcome of a step into. */
export type Result<Out> =
  | { readonly ok: true; readonly value: Out }
  | { readonly ok: false; readonly error: FlowError };

/** The options of `retry`. */
export interface RetryOptions {
  /** How many times to run the step at most, counting the first. */
  readonly attempts: number;
  /** Milliseconds to wait before the next try, or a function of how many have failed. */
  readonly delay?: number | ((failures: number) => number);
  /** Decides whether a failure is worth another try. Every failure is, by default. */
  readonly shouldRetry?: (error: FlowError) => boolean;
}
