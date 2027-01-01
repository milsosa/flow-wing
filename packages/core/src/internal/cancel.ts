import type { Scope } from '../types/step.ts';

/** Where a scope keeps whether a flow around it has ended by itself, and not because the run was cancelled or took too long. */
export const outerFlowHasEnded = Symbol('outerFlowHasEnded');

/** Where a scope keeps what can cancel it, from the outside in: the run, and each timeout or plugin around it. */
export const cancellers = Symbol('cancellers');

/** Whether nothing can cancel it but the flow around it. A timeout of its own could, for example. */
export const isCancelledWithItsFlow = ({ signal, [cancellers]: around }: Pick<Scope, 'signal' | typeof cancellers>) =>
  !around?.some((canceller) => canceller.signal === signal);

/** Runs `work` in a scope that can be cancelled without the ones around it. It is also cancelled when they are. */
export async function withCanceller<Out, Context>(
  scope: Scope<Context>,
  work: (scope: Scope<Context>, canceller: AbortController) => Promise<Out>,
): Promise<Out> {
  const { signal, [cancellers]: outer = [] } = scope;
  const canceller = new AbortController();
  // Like `AbortSignal.any`, but faster.
  const cancel = () => canceller.abort(signal.reason);
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel);
  try {
    return await work({ ...scope, signal: canceller.signal, [cancellers]: [...outer, canceller] }, canceller);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
