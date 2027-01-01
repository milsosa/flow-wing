export function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
}

/**
 * JavaScript timers don't fail on a wait they can't handle: they fire at once. That goes for NaN, for negative numbers,
 * and for more than 2 ** 31 - 1 ms (24.8 days). A timeout of 30 days, or one read from a missing setting, would then
 * stop every step right away, with nothing that says why.
 */
export function assertTimerCanWait(name: string, ms: number): void {
  if (!(ms >= 0 && ms < 2 ** 31)) {
    throw new RangeError(`${name} must be from 0 to ${2 ** 31 - 1} ms, which is 24.8 days, got ${ms}`);
  }
}
