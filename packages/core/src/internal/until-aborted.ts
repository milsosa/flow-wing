/**
 * Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. Then it rejects with
 * the reason, after `cleanUp`. If `output` settles during that, it still counts.
 */
export function untilAborted<Out>(
  output: Promise<Out>,
  signal: AbortSignal,
  cleanUp?: () => Promise<unknown>,
): Promise<Out> {
  return new Promise((resolve, reject) => {
    const cancel = async () => {
      await cleanUp?.();
      reject(signal.reason);
    };
    if (signal.aborted) void cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel);
    output.finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject);
  });
}
