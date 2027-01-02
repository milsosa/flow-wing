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

const abortsToDo: (() => void)[] = [];
let isAborting = false;

/**
 * Aborts a controller that others may depend on, which then abort theirs. They take turns, and don't abort inside each other, because
 * that would fill the stack when many flows are inside each other. All of them are aborted when the first call returns.
 */
export function abortInTurn(controller: AbortController, reason: unknown): void {
  abortsToDo.push(() => controller.abort(reason));
  if (isAborting) return;
  isAborting = true;
  try {
    for (const abort of abortsToDo) abort(); // also the ones that are added meanwhile
  } finally {
    abortsToDo.length = 0;
    isAborting = false;
  }
}

/** The same scope, but nothing that cancels the one around it reaches it. Undoing has to work after a cancel. */
export const outOfReach = <Given extends CancelScope>(scope: Given): Given =>
  mark(scope, { signal: new AbortController().signal, [outerFlowHasEnded]: undefined, [cancellers]: undefined });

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
    return await work(mark(scope, { signal: canceller.signal, [cancellers]: all }), canceller);
  } finally {
    stopListening();
  }
}
