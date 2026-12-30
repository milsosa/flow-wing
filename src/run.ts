/** What every step receives next to its input. */
export interface Run<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Aborted when the caller cancels the run, or when a sibling step in `all`/`each` fails. */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Told about every step, given by the caller. One, or several. */
  readonly hooks?: Hooks | readonly Hooks[] | undefined;
  /**
   * Calls another step from inside this one, keeping the context, signal and path.
   * @example flow<User>().pipe((user, { to }) => (user.isPro ? to(proSetup)(user) : to(freeSetup)(user)))
   */
  readonly to: <In, Out>(step: Step<In, Out, Context>) => (input: In) => Promise<Awaited<Out>>;
  /** Collects how to undo the steps that ran, for the flow around them. Internal. */
  readonly [undoList]?: UndoList;
}

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, run: Run<Context>) => Out;

export interface StepInfo {
  /** The last part of `path`, such as `chargeCard`. */
  readonly name: string;
  readonly path: readonly string[];
  /** `undo` when the step is undoing another one. */
  readonly kind: 'step' | 'undo';
  readonly input: unknown;
}

export const callInside = Symbol('callInside');

/** How a step ended, and how long it took in milliseconds. */
export type StepResult = { readonly ms: number } & (
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: FlowError }
);

/**
 * Called when a step starts and ends, for logs, metrics and tracing. Hooks only watch: they can't change or delay a step.
 * Both get the same `step` object. A hook that throws doesn't fail the step: it's reported as an uncaught exception.
 * @example
 * const log: Hooks = {
 *   onEnd: ({ path }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', path.join(' > '), ms),
 * };
 */
export interface Hooks {
  /** Which steps to tell these hooks about. Every step, by default. */
  readonly when?: (step: StepInfo) => boolean;
  readonly onStart?: (step: StepInfo) => void;
  readonly onEnd?: (step: StepInfo, result: StepResult) => void;
  /** Calls the step's function, so that tracing can make its span the active one. Internal. */
  readonly [callInside]?: <Out>(step: StepInfo, call: () => Out) => Out;
}

/** Every failure inside a flow rejects with this. `cause` is what the step threw, or why the run was cancelled. */
export class FlowError extends Error {
  readonly path: readonly string[];
  /** The undo steps that failed too, so what they should have undone is still there. */
  readonly undoErrors: readonly FlowError[];

  constructor(path: readonly string[], cause: unknown, undoErrors: readonly FlowError[] = []) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const notUndone = undoErrors.map((error) => `; could not undo: ${error.message}`).join('');
    super(`${path.join(' > ')}: ${reason}${notUndone}`, { cause });
    this.name = 'FlowError';
    this.path = path;
    this.undoErrors = undoErrors;
  }
}

/** `children` collects the steps called through `to` that are still running. */
export function createRun<Context>(
  settings: Omit<Run<Context>, 'to'>,
  children = new Set<Promise<unknown>>(),
): Run<Context> {
  const run: Run<Context> = {
    ...settings,
    to: (step) => (input) => {
      const child = callStep(step, input, run).finally(() => children.delete(child));
      children.add(child);
      return child;
    },
  };
  return run;
}

/**
 * Runs one step as a child of `parent`, tells the hooks, and records where it failed if it throws.
 * Without a label it runs as a part of its parent, not as a step of its own.
 */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Run<Context>,
  label = step.name,
  kind: StepInfo['kind'] = 'step',
): Promise<Awaited<Out>> {
  const { signal } = parent;
  const path = label ? [...parent.path, label] : parent.path;
  const children = new Set<Promise<unknown>>();
  const info: StepInfo = { name: label, path, kind, input };
  const hooks = label ? [parent.hooks ?? []].flat().filter((hook) => report(() => hook.when?.(info) ?? true)) : [];
  const start = performance.now();
  const end = (result: StepResult) => {
    for (const hook of hooks) report(() => hook.onEnd?.(info, result));
  };
  for (const hook of hooks) report(() => hook.onStart?.(info));

  try {
    signal.throwIfAborted();
    let call = () => step(input, createRun({ ...parent, path }, children));
    for (const { [callInside]: inside } of hooks) {
      const inner = call;
      if (inside) call = () => inside(info, inner);
    }
    const result = call();
    // Built-in steps stop by themselves, because the steps inside them do.
    const raced = result instanceof Promise && !builtIns.has(step) ? untilAborted(result, signal, children) : result;
    const value = await raced;
    if (!builtIns.has(step)) signal.throwIfAborted();
    end({ ok: true, value, ms: performance.now() - start });
    return value;
  } catch (cause) {
    // Steps started through `to` may still be running, and have to be undone too once they're done.
    await Promise.allSettled(children);
    // A nested step already recorded a more precise path below this one.
    const isPrecise = cause instanceof FlowError && path.every((part, i) => cause.path[i] === part);
    const error = isPrecise ? cause : new FlowError(path, signal.aborted ? signal.reason : cause);
    end({ ok: false, error, ms: performance.now() - start });
    throw error;
  }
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

/** Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. */
function untilAborted<Out>(output: Promise<Out>, signal: AbortSignal, children: Set<Promise<unknown>>): Promise<Out> {
  return new Promise((resolve, reject) => {
    const cancel = async () => {
      // The children are being cancelled too. Let them clean up: their errors say more precisely where.
      const settled = await Promise.allSettled(children);
      reject(settled.find((child) => child.status === 'rejected')?.reason ?? signal.reason);
    };
    if (signal.aborted) void cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel, { once: true });
    output.finally(() => signal.removeEventListener('abort', cancel)).then(resolve, reject);
  });
}

export const undoList = Symbol('undoList');
export type UndoList = (() => Promise<unknown>)[];

/** Undoes the newest step first, carries on if an undo fails, and returns the error to reject with. */
export async function rollBack(undos: UndoList, error: FlowError): Promise<FlowError> {
  const undoErrors = [...error.undoErrors];
  for (const undo of undos.splice(0).reverse()) {
    await undo().catch((undoError: FlowError) => undoErrors.push(undoError));
  }
  return undoErrors.length > error.undoErrors.length ? new FlowError(error.path, error.cause, undoErrors) : error;
}

const builtIns = new WeakSet<object>();

/** Marks a step made by this library. Its name is set here because bundlers may rename functions. */
export function builtIn<Fn extends object>(name: string, step: Fn): Fn {
  builtIns.add(step);
  return Object.defineProperty(step, 'name', { value: name, configurable: true });
}
