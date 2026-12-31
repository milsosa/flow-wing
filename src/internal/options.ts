import { toFlowError } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { RetryFunction, RetryOptions, StepOptions } from '../types/options.ts';
import { assertPositiveInteger, assertTimerCanWait } from './assert.ts';

/** Where a scope keeps the options that count for the steps inside a flow. */
export const defaults = Symbol('defaults');

/** What a step was given replaces the rest, and `false` turns it off. */
export const merged = (base: StepOptions, given: StepOptions = {}): StepOptions => ({
  timeout: given.timeout ?? base.timeout ?? false,
  retry: given.retry ?? base.retry ?? false,
});

/** Checked when options are given, so that a mistake shows up before the step runs. */
export function checkOptions({ timeout, retry }: StepOptions = {}): void {
  if (timeout !== undefined && timeout !== false) {
    assertPositiveInteger('timeout', timeout);
    assertTimerCanWait('timeout', timeout);
  }
  if (typeof retry === 'object') {
    assertPositiveInteger('attempts', retry.attempts);
    if (typeof retry.delay === 'number') assertTimerCanWait('delay', retry.delay);
  }
}

const longestWait = 30_000;

function fromOptions({ attempts, delay = 200, backoff = 'exponential', shouldRetry }: RetryOptions): RetryFunction {
  return (error, failures) => {
    if (failures >= attempts || shouldRetry?.(error) === false) return false;
    if (typeof delay === 'function') return delay(failures);
    if (backoff === 'constant') return delay;
    const wait = Math.min(delay * 2 ** (failures - 1), Math.max(delay, longestWait));
    return wait * (0.5 + Math.random() / 2);
  };
}

/** Asks how long to wait before another try. If that goes wrong, the step fails, and still tells why it was failing. */
export function waitBeforeRetry(
  retry: RetryOptions | RetryFunction,
  error: FlowError,
  failures: number,
  path: readonly string[],
): number | false {
  const decide = typeof retry === 'function' ? retry : fromOptions(retry);
  try {
    const ms = decide(error, failures);
    if (ms !== false) assertTimerCanWait('the wait before another try', ms);
    return ms;
  } catch (cause) {
    const { message } = toFlowError(cause, []);
    throw toFlowError(new Error(`could not decide whether to try again: ${message}`, { cause: error }), path);
  }
}
