import { toFlowError } from '../errors.ts';
import type { Hooks, StepInfo, StepResult } from '../types/hooks.ts';

type GivenHooks = Hooks | readonly Hooks[] | undefined;

/** Hooks of the app, of a flow and of a run add up. The same ones are told once. */
export const combineHooks = (...given: GivenHooks[]): readonly Hooks[] => [
  ...new Set(given.flat().filter((hooks) => hooks !== undefined)),
];

/** Runs a step, and tells the hooks when it starts and how it ends. */
export async function runWithHooks<Out>(
  step: StepInfo,
  givenHooks: GivenHooks,
  handled: boolean,
  execute: () => Promise<Out>,
): Promise<Out> {
  const hooks = combineHooks(givenHooks).filter((hook) => callSafely(() => hook.when?.(step) ?? true));
  const start = performance.now();
  callHooks(hooks, (hook) => hook.onStart?.(step));
  try {
    const value = await runInsideHooks(hooks, step, execute);
    const result = { ok: true, value, ms: performance.now() - start } as const;
    callHooks(hooks, (hook) => hook.onEnd?.(step, result));
    return value;
  } catch (error) {
    callFailureHooks(hooks, step, error, handled, performance.now() - start);
    throw error;
  }
}

/** A cancelled step isn't handled: `asResult` lets the run end. */
function callFailureHooks(hooks: readonly Hooks[], step: StepInfo, cause: unknown, handled: boolean, ms: number) {
  const error = toFlowError(cause, step.path);
  const cancelled = step.signal.aborted;
  const result: StepResult = { ok: false, error, handled: handled && !cancelled, ms };
  callHooks(hooks, (hook) => hook.onEnd?.(step, result));
  if (!handled && !cancelled) callHooks(hooks, (hook) => hook.onFail?.(step, error));
}

function callHooks(hooks: readonly Hooks[], call: (hook: Hooks) => unknown) {
  for (const hook of hooks) callSafely(() => call(hook));
}

/** Runs the step inside the `runInside` of every hook. The first hook is the closest to the step. */
const runInsideHooks = <Out>(hooks: readonly Hooks[], step: StepInfo, execute: () => Promise<Out>): Promise<Out> =>
  hooks.reduce((runInner, hook) => () => runInsideHook(hook, step, runInner), execute)();

/** The step runs once, whatever the hook does. */
function runInsideHook<Out>(hook: Hooks, step: StepInfo, execute: () => Promise<Out>): Promise<Out> {
  let result: Promise<Out> | undefined;
  const executeOnce = () => (result ??= execute());
  // The hook doesn't get the promise, or an async one would fail on its own when the step does.
  callSafely(() => hook.runInside?.(step, () => void executeOnce()));
  return executeOnce();
}

/** Calls a hook. If it throws, or is async and fails later, the error is logged, and the run goes on as if nothing had happened. */
function callSafely<Out>(callHook: () => Out): Out | undefined {
  try {
    const result = callHook();
    if (result instanceof Promise) result.catch(logHookError);
    return result;
  } catch (error) {
    logHookError(error);
    return undefined;
  }
}

const logHookError = (error: unknown) => console.error('A hook failed:', error);
