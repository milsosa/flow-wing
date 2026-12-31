/** Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. */
export function untilAborted<Out>(
  output: Promise<Out>,
  signal: AbortSignal,
  reasonOf: () => Promise<unknown> = async () => signal.reason,
): Promise<Out> {
  return new Promise((resolve, reject) => {
    const cancel = async () => reject(await reasonOf());
    if (signal.aborted) void cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel, { once: true });
    output.finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject);
  });
}
