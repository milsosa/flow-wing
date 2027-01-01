/**
 * Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. Then it rejects with
 * the reason, or with an error that says more, if `findExactError` finds one.
 */
export function untilAborted<Out>(
  output: Promise<Out>,
  signal: AbortSignal,
  findExactError?: () => Promise<unknown>,
): Promise<Out> {
  return new Promise((resolve, reject) => {
    const cancel = async () => reject((await findExactError?.()) ?? signal.reason);
    if (signal.aborted) void cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel);
    output.finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject);
  });
}
