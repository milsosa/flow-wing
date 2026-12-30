import type { FlowError } from '../errors.ts';
import type { Hooks, StepInfo, StepResult } from '../types/hooks.ts';

/** Runs a step with something active around it, such as a trace span. */
export type RunInside = (call: () => Promise<unknown>) => Promise<unknown>;

/** Runs a step, and tells the hooks when it starts and how it ends. */
export async function tellHooks<Out>(
  step: StepInfo,
  given: Hooks | readonly Hooks[] = [],
  execute: (runInside: RunInside) => Promise<Out>,
): Promise<Out> {
  const hooks = [given].flat().filter((hook) => report(() => hook.when?.(step) ?? true));
  const start = performance.now();
  const end = (result: StepResult) => {
    for (const hook of hooks) report(() => hook.onEnd?.(step, result));
  };

  for (const hook of hooks) report(() => hook.onStart?.(step));
  try {
    const value = await execute(insideAll(hooks, step));
    end({ ok: true, value, ms: performance.now() - start });
    return value;
  } catch (error) {
    end({ ok: false, error: error as FlowError, ms: performance.now() - start });
    throw error;
  }
}

/** Joins the `runInside` of every hook into one. The first hook is the closest to the step. */
const insideAll =
  (hooks: readonly Hooks[], step: StepInfo): RunInside =>
  (call) =>
    hooks.reduce((inner, hook) => (hook.runInside ? () => runInsideOne(hook, step, inner) : inner), call)();

/** The step runs once, whatever the hook does. */
function runInsideOne(hook: Hooks, step: StepInfo, call: () => Promise<unknown>): Promise<unknown> {
  let result: Promise<unknown> | undefined;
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
