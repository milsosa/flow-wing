import { toFlowError } from '../errors.ts';
import type { Hooks, StepInfo, StepResult } from '../types/hooks.ts';

type SomeHooks = Hooks | readonly Hooks[] | undefined;

/** Hooks of the app, of a flow and of a run add up. The same ones are told once. */
export const together = (...hooks: SomeHooks[]): readonly Hooks[] => [...new Set(hooks.flatMap((some) => some ?? []))];

/** Runs a step, and tells the hooks when it starts and how it ends. */
export async function tellHooks<Out>(
  step: StepInfo,
  given: SomeHooks,
  handled: boolean,
  execute: () => Promise<Out>,
): Promise<Out> {
  const hooks = together(given).filter((hook) => report(() => hook.when?.(step) ?? true));
  const start = performance.now();
  tell(hooks, (hook) => hook.onStart?.(step));
  try {
    const value = await runInsideAll(hooks, step, execute);
    const result = { ok: true, value, ms: performance.now() - start } as const;
    tell(hooks, (hook) => hook.onEnd?.(step, result));
    return value;
  } catch (error) {
    tellFailure(hooks, step, error, handled, performance.now() - start);
    throw error;
  }
}

/** A cancelled step isn't handled: `asResult` lets the run end. */
function tellFailure(hooks: readonly Hooks[], step: StepInfo, cause: unknown, handled: boolean, ms: number) {
  const error = toFlowError(cause, step.path);
  const cancelled = step.signal.aborted;
  const result: StepResult = { ok: false, error, handled: handled && !cancelled, ms };
  tell(hooks, (hook) => hook.onEnd?.(step, result));
  if (!handled && !cancelled) tell(hooks, (hook) => hook.onFail?.(step, error));
}

function tell(hooks: readonly Hooks[], call: (hook: Hooks) => void) {
  for (const hook of hooks) report(() => call(hook));
}

/** Runs the step inside the `runInside` of every hook. The first hook is the closest to the step. */
const runInsideAll = <Out>(hooks: readonly Hooks[], step: StepInfo, execute: () => Promise<Out>): Promise<Out> =>
  hooks.reduce((inner, hook) => (hook.runInside ? () => runInsideOne(hook, step, inner) : inner), execute)();

/** The step runs once, whatever the hook does. */
function runInsideOne<Out>(hook: Hooks, step: StepInfo, call: () => Promise<Out>): Promise<Out> {
  let result: Promise<Out> | undefined;
  const once = () => (result ??= call());
  // The hook doesn't get the promise, or an async one would fail on its own when the step does.
  report(() => hook.runInside?.(step, () => void once()));
  return once();
}

/** Calls a hook. If it throws, the error surfaces on its own, as it does for the listeners of an `EventTarget`. */
function report<Out>(callHook: () => Out): Out | undefined {
  try {
    return callHook();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
    return undefined;
  }
}
