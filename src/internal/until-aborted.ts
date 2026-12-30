import type { InnerSteps } from './inner-steps.ts';

/** Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. */
export function untilAborted<Out>(output: Promise<Out>, signal: AbortSignal, innerSteps: InnerSteps): Promise<Out> {
  return new Promise((resolve, reject) => {
    const cancel = async () => {
      // The inner steps are being cancelled too. Let them clean up: their errors say more precisely where.
      reject((await innerSteps.firstError()) ?? signal.reason);
    };
    if (signal.aborted) void cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel, { once: true });
    output.finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject);
  });
}
