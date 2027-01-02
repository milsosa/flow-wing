import type { Scope } from '../types/step.ts';
import { cancellers, mark, markOf, outerFlowHasEnded } from './marks.ts';
import type { Marks } from './marks.ts';

export type CancelScope = Marks & Pick<Scope, 'signal'>;

/** Whether nothing can cancel it but the flow around it. A timeout of its own could, for example. */
export const isCancelledWithItsFlow = (scope: CancelScope) =>
  !markOf(scope, cancellers)?.some((canceller) => canceller.signal === scope.signal);

/** Reacts once to a cancel, also to one from before. Returns what stops it from listening. */
export function onAbort(signal: AbortSignal, react: () => void): () => void {
  if (signal.aborted) {
    react();
    return () => {};
  }
  signal.addEventListener('abort', react, { once: true });
  return () => signal.removeEventListener('abort', react);
}

/** The same scope, but nothing that cancels the one around it reaches it. Undoing has to work after a cancel. */
export const outOfReach = <Given extends CancelScope>(scope: Given): Given =>
  mark({ ...scope, signal: new AbortController().signal }, { [outerFlowHasEnded]: undefined, [cancellers]: undefined });

/** Runs `work` in a scope that can be cancelled without the ones around it. It is also cancelled when they are. */
export async function withCanceller<Out, Context>(
  scope: Scope<Context>,
  work: (scope: Scope<Context>, canceller: AbortController) => Promise<Out>,
): Promise<Out> {
  const { signal } = scope;
  const canceller = new AbortController();
  // Like `AbortSignal.any`, but faster.
  const stopListening = onAbort(signal, () => canceller.abort(signal.reason));
  try {
    const all = [...(markOf(scope, cancellers) ?? []), canceller];
    return await work(mark({ ...scope, signal: canceller.signal }, { [cancellers]: all }), canceller);
  } finally {
    stopListening();
  }
}
