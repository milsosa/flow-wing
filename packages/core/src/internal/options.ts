import { messageOf, toFlowError } from '../errors.ts';
import type { FlowError } from '../errors.ts';
import type { RetryFunction, RetryOptions, StepOptions } from '../types/options.ts';
import { assertPositiveInteger, assertTimerCanWait } from './assert.ts';

/** Where a scope keeps the options that count for the steps inside a flow. */
export const stepDefaults = Symbol('stepDefaults');

/** What a step was given replaces the rest. `false` turns it off, and an option that is undefined was not given. */
export const mergeOptions = (base: StepOptions = {}, given: StepOptions = {}): StepOptions => ({
  ...base,
  ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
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

const longestDoubledDelay = 30_000;

function retryFunctionFrom({ attempts, delay = 200, backoff, shouldRetry }: RetryOptions): RetryFunction {
  return (error, failures) => {
    if (failures >= attempts || shouldRetry?.(error) === false) return false;
    if (typeof delay === 'function') return delay(failures);
    if (backoff === 'constant') return delay;
    const wait = Math.min(delay * 2 ** (failures - 1), Math.max(delay, longestDoubledDelay));
    return wait * (0.5 + Math.random() / 2);
  };
}

/** Asks how long to wait before another try. If that goes wrong, the step fails, and still tells why it was failing. */
export function delayBeforeRetry(
  retry: RetryOptions | RetryFunction,
  error: FlowError,
  failures: number,
  path: readonly string[],
): number | false {
  const retryFunction = typeof retry === 'function' ? retry : retryFunctionFrom(retry);
  try {
    const ms = retryFunction(error, failures);
    // Stryker disable next-line ConditionalExpression,BooleanLiteral: `false` passes the check too, the condition is for its type
    if (ms !== false) assertTimerCanWait('the wait before another try', ms);
    return ms;
  } catch (cause) {
    const message = `could not decide whether to try again: ${messageOf(cause)}`;
    throw toFlowError(new Error(message, { cause: error }), path);
  }
}
