import type { Scope } from '../types/step.ts';
import { onAbort, withCanceller } from './cancel.ts';

/** Waits. If the run is cancelled, it stops waiting. */
export async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  const { promise: awake, resolve: wake } = Promise.withResolvers<void>();
  const timer = setTimeout(wake, ms);
  const stopListening = onAbort(signal, wake);
  await awake;
  clearTimeout(timer);
  stopListening();
}

/** Runs `work` in a scope that is cancelled after `ms` milliseconds, if there is a limit. */
export async function withTimeLimit<Out, Context>(
  ms: number | false | undefined,
  scope: Scope<Context>,
  work: (scope: Scope<Context>) => Promise<Out>,
): Promise<Out> {
  if (!ms) return work(scope);
  return withCanceller(scope, async (limitedScope, canceller) => {
    const timer = setTimeout(() => canceller.abort(new DOMException(`took longer than ${ms} ms`, 'TimeoutError')), ms);
    try {
      return await work(limitedScope);
    } finally {
      clearTimeout(timer);
    }
  });
}
