/** Waits. If the run is cancelled, it stops waiting. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    if (signal.aborted) wake();
    signal.addEventListener('abort', wake);
  });
}

/** Gives `work` a signal that aborts after `ms` milliseconds, if there is a limit, or when `signal` does. */
export async function withTimeLimit<Out>(
  ms: number | false | undefined,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<Out>,
): Promise<Out> {
  if (!ms) return work(signal);
  const controller = new AbortController();
  // Like `AbortSignal.any`, but faster.
  const cancel = () => controller.abort(signal.reason);
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel);
  const timer = setTimeout(() => controller.abort(new DOMException(`took longer than ${ms} ms`, 'TimeoutError')), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
