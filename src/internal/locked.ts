import type { Scope, Step } from '../types/step.ts';
import { memoryLocks } from './memory-locks.ts';
import { callStep, createScope } from './run-step.ts';
import { selfStopping } from './self-stopping.ts';

/** The calls that a lock has to outlive. A step that was cut short may still be working. */
export const runningCalls = Symbol('runningCalls');
/** The names of the locks held around a step. */
export const heldLocks = Symbol('heldLocks');

const inThisProcess = memoryLocks();

/** Runs a step while holding a lock, until everything that the step started has really ended. */
export function locked<In, Out, Context>(
  step: Step<In, Out, Context>,
  nameOf: (input: In) => string,
): Step<In, Promise<Awaited<Out>>, Context> {
  const wrapped = (input: In, scope: Scope<Context>) => {
    const name = nameOf(input);
    const held = scope[heldLocks] ?? [];
    if (held.includes(name)) throw new Error(`the lock "${name}" is already held by a step around this one`);

    return new Promise<Awaited<Out>>((resolve, reject) => {
      const work = async (lock: { readonly signal?: AbortSignal }) => {
        const running = new Set<Promise<unknown>>();
        const inside = selfStopping('', (_: In, inner: Scope<Context>) => {
          const signal = lock.signal ? AbortSignal.any([inner.signal, lock.signal]) : inner.signal;
          const settings = { ...inner, signal, [runningCalls]: running, [heldLocks]: [...held, name] };
          return callStep(step, input, createScope(settings), '');
        });
        // The caller hears at once how it ended, but the lock waits for calls that were cut short.
        await scope.run(inside, input).then(resolve, reject);
        await Promise.allSettled(running);
      };
      (scope.locks ?? inThisProcess).request(name, { signal: scope.signal }, work).catch(reject);
    });
  };
  return Object.defineProperty(wrapped, 'name', { value: step.name });
}
