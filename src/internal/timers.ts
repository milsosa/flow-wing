/** Waits, unless the run is cancelled first. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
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
export function assertCanWait(ms: number, options?: ErrorOptions): void {
  if (ms >= 2 ** 31) throw new RangeError(`a timer can wait for 24.8 days at most, got ${ms} ms`, options);
}
