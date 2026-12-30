import type { Children } from './children.ts';

/** Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. */
export function untilAborted<Out>(output: Promise<Out>, signal: AbortSignal, children: Children): Promise<Out> {
  return new Promise((resolve, reject) => {
    const cancel = async () => {
      // The children are being cancelled too. Let them clean up: their errors say more precisely where.
      reject((await children.firstError()) ?? signal.reason);
    };
    if (signal.aborted) void cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel, { once: true });
    output.finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject);
  });
}
