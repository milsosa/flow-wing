import { toFlowError } from '../errors.ts';
import type { Hooks, StepInfo, StepResult } from '../types/hooks.ts';

/** Runs a step, and tells the hooks when it starts and how it ends. */
export async function tellHooks<Out>(
  step: StepInfo,
  given: Hooks | readonly Hooks[] = [],
  execute: () => Promise<Out>,
): Promise<Out> {
  const hooks = [given].flat().filter((hook) => report(() => hook.when?.(step) ?? true));
  const start = performance.now();
  const end = (result: StepResult) => {
    for (const hook of hooks) report(() => hook.onEnd?.(step, result));
  };

  for (const hook of hooks) report(() => hook.onStart?.(step));
  try {
    const value = await runInsideAll(hooks, step, execute);
    end({ ok: true, value, ms: performance.now() - start });
    return value;
  } catch (error) {
    end({ ok: false, error: toFlowError(error, step.path), ms: performance.now() - start });
    throw error;
  }
}

/** Runs the step inside the `runInside` of every hook. The first hook is the closest to the step. */
const runInsideAll = <Out>(hooks: readonly Hooks[], step: StepInfo, execute: () => Promise<Out>): Promise<Out> =>
  hooks.reduce((inner, hook) => (hook.runInside ? () => runInsideOne(hook, step, inner) : inner), execute)();

/** The step runs once, whatever the hook does. */
function runInsideOne<Out>(hook: Hooks, step: StepInfo, call: () => Promise<Out>): Promise<Out> {
  let result: Promise<Out> | undefined;
  const once = () => (result ??= call());
  report(() => hook.runInside?.(step, once));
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
