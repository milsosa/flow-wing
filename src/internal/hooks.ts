import { toFlowError } from '../errors.ts';
import type { Hooks, StepInfo, StepResult, StepRetry } from '../types/hooks.ts';

type GivenHooks = Hooks | readonly Hooks[] | undefined;

/** Hooks of the app, of a flow and of a run add up. The same ones are told once. */
export const combineHooks = (...given: GivenHooks[]): readonly Hooks[] => [
  ...new Set(given.flat().filter((hooks) => hooks !== undefined)),
];

export type TellRetry = (retry: StepRetry) => void;

/** Runs a step, and tells the hooks when it starts, when it is tried again and how it ends. */
export async function runWithHooks<Out>(
  step: StepInfo,
  givenHooks: GivenHooks,
  handled: boolean,
  execute: (tellRetry: TellRetry) => Promise<Out>,
): Promise<Out> {
  const hooks = combineHooks(givenHooks).filter((hook) => callSafely(() => hook.when?.(step) ?? true));
  const tellRetry: TellRetry = (retry) => callHooks(hooks, (hook) => hook.onRetry?.(step, retry));
  const start = performance.now();
  callHooks(hooks, (hook) => hook.onStart?.(step));
  try {
    const value = await runInsideHooks(hooks, step, () => execute(tellRetry));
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

function callHooks(hooks: readonly Hooks[], call: (hook: Hooks) => void) {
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

/** Calls a hook. If it throws, the error surfaces on its own, as it does for the listeners of an `EventTarget`. */
function callSafely<Out>(callHook: () => Out): Out | undefined {
  try {
    return callHook();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
    return undefined;
  }
}
