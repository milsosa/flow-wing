/** What every step receives next to its input. */
export interface Scope<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Aborted when the caller cancels the run, or when a sibling step in `all`/`each` fails. */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Told about every step, given by the caller. One, or several. */
  readonly hooks?: Hooks | readonly Hooks[] | undefined;
  /** Decides how steps are run, given by the caller. Steps simply run without one. */
  readonly engine?: Engine | undefined;
  /**
   * Calls another step from inside this one, keeping the context, signal and path.
   * @example flow<User>().pipe((user, { run }) => run(user.isPro ? proSetup : freeSetup, user))
   */
  readonly run: <In, Out>(step: Step<In, Out, Context>, input: In) => Promise<Awaited<Out>>;
  /** Collects how to undo the steps that ran, for the flow around them. Internal. */
  readonly [undoList]?: UndoList;
}

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, scope: Scope<Context>) => Out;

export interface StepInfo {
  /** The last part of `path`, such as `chargeCard`. */
  readonly name: string;
  readonly path: readonly string[];
  /** `undo` when the step is undoing another one. */
  readonly kind: 'step' | 'undo';
  readonly input: unknown;
  /** Aborted when the step is cancelled, which tells that apart from a failure of its own. */
  readonly signal: AbortSignal;
}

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
  /**
   * Makes something active while the step runs, such as a trace span in an `AsyncLocalStorage`. It has to call `call`.
   * @example runInside: (step, call) => storage.run(step.name, call)
   */
  readonly runInside?: (step: StepInfo, call: () => void) => void;
}

/**
 * Decides how each step is run. This is for extensions that need more than watching, such as durable flows, which return a
 * saved output instead of running a step again. A run has one engine at most, so there is no order of engines to think about.
 *
 * `execute` runs the step and tells the hooks. Without it, the step doesn't run and the hooks aren't told.
 * Steps that call other steps, such as flows, go through the engine too.
 * @example const plain: Engine = { run: (step, execute) => execute() };
 */
export interface Engine {
  readonly run: (step: StepInfo, execute: () => Promise<unknown>) => Promise<unknown>;
}

/** Every failure inside a flow rejects with this. `cause` is what the step threw, or why the run was cancelled. */
export class FlowError extends Error {
  readonly path: readonly string[];
  /** The undo steps that failed too, so what they should have undone is still there. */
  readonly undoErrors: readonly FlowError[];

  constructor(path: readonly string[], cause: unknown, undoErrors: readonly FlowError[] = undoErrorsOf(cause)) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    // The message of the cause already mentions its own.
    const others = undoErrors.filter((error) => !undoErrorsOf(cause).includes(error));
    super(`${path.join(' > ')}: ${reason}${others.map(({ message }) => `; could not undo: ${message}`).join('')}`, {
      cause,
    });
    this.name = 'FlowError';
    this.path = path;
    this.undoErrors = undoErrors;
  }
}

const undoErrorsOf = (error: unknown) => (error instanceof FlowError ? error.undoErrors : []);

/** Adds failed undos from elsewhere to an error, so that none of them goes unnoticed. */
export function withUndoErrors(error: FlowError, others: readonly FlowError[]): FlowError {
  const undoErrors = new Set([...error.undoErrors, ...others]);
  return undoErrors.size > error.undoErrors.length ? new FlowError(error.path, error.cause, [...undoErrors]) : error;
}

/** The steps that one step calls with `run`. They never outlive it. */
class Children {
  readonly running = new Set<Promise<unknown>>();
  readonly undoErrors: FlowError[] = [];
  private stop: AbortController | undefined;
  private readonly parent: AbortSignal;
  private readonly cancel = () => this.stop?.abort(this.parent.reason);

  constructor(parent: AbortSignal) {
    this.parent = parent;
  }

  start<Out>(call: (signal: AbortSignal) => Promise<Out>): Promise<Out> {
    if (!this.stop) {
      this.stop = new AbortController();
      // Like `AbortSignal.any`, but faster.
      if (this.parent.aborted) this.cancel();
      else this.parent.addEventListener('abort', this.cancel, { once: true });
    }
    const child = call(this.stop.signal)
      .catch((error: FlowError) => {
        this.undoErrors.push(...error.undoErrors);
        throw error;
      })
      .finally(() => this.running.delete(child));
    this.running.add(child);
    return child;
  }

  /** Cancels the ones that are still running, and waits until they have undone their work. */
  async end(reason: unknown) {
    if (!this.stop) return;
    this.parent.removeEventListener('abort', this.cancel);
    this.stop.abort(reason);
    await Promise.allSettled(this.running);
  }
}

export function createScope<Context>(
  settings: Omit<Scope<Context>, 'run'>,
  children = new Children(settings.signal),
): Scope<Context> {
  const scope: Scope<Context> = {
    ...settings,
    run: (step, input) => children.start((signal) => callStep(step, input, { ...scope, signal })),
  };
  return scope;
}

/**
 * Runs one step as a child of `parent`, through the engine if there is one, and records where it failed if it throws.
 * Without a label it runs as a part of its parent, not as a step of its own.
 */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  label = step.name,
  kind: StepInfo['kind'] = 'step',
): Promise<Awaited<Out>> {
  if (!label) return execute(step, input, parent, []);

  const path = [...parent.path, label];
  const info: StepInfo = { name: label, path, kind, input, signal: parent.signal };
  const run = () => tellHooks(info, parent.hooks, (inside) => execute(step, input, { ...parent, path }, inside));
  if (!parent.engine) return run();
  try {
    return (await parent.engine.run(info, run)) as Awaited<Out>;
  } catch (cause) {
    throw toFlowError(cause, path);
  }
}

type RunInside = (call: () => Promise<unknown>) => Promise<unknown>;

async function execute<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Scope<Context>,
  inside: readonly RunInside[],
): Promise<Awaited<Out>> {
  const { signal, path } = parent;
  const children = new Children(signal);
  try {
    signal.throwIfAborted();
    // Async, so that it never throws, and a query builder that is only like a promise becomes a real one.
    const call = async () => step(input, createScope(parent, children));
    const result = inside.reduce<typeof call>(
      (inner, runInside) => () => runInside(inner) as ReturnType<typeof call>,
      call,
    )();
    // Built-in steps stop by themselves, because the steps inside them do.
    if (builtIns.has(step)) return await result;
    const output = await untilAborted(result, signal, children.running);
    signal.throwIfAborted();
    const undoErrors = children.undoErrors.length;
    await children.end(new DOMException('the step that started it has ended', 'AbortError'));
    if (children.undoErrors.length > undoErrors) throw new Error('could not undo a step that was no longer needed');
    return output;
  } catch (cause) {
    await children.end(cause);
    const error = toFlowError(signal.aborted && !isFrom(cause, path) ? signal.reason : cause, path);
    throw withUndoErrors(error, children.undoErrors);
  }
}

/** A nested step has already recorded a more precise path below this one. */
const isFrom = (cause: unknown, path: readonly string[]): cause is FlowError =>
  cause instanceof FlowError && path.every((part, i) => cause.path[i] === part);

const toFlowError = (cause: unknown, path: readonly string[]) =>
  isFrom(cause, path) ? cause : new FlowError(path, cause);

async function tellHooks<Out>(
  step: StepInfo,
  given: Scope['hooks'] = [],
  execute: (inside: RunInside[]) => Promise<Out>,
): Promise<Out> {
  const hooks = [given].flat().filter((hook) => report(() => hook.when?.(step) ?? true));
  const start = performance.now();
  const end = (result: StepResult) => {
    for (const hook of hooks) report(() => hook.onEnd?.(step, result));
  };

  for (const hook of hooks) report(() => hook.onStart?.(step));
  try {
    const value = await execute(
      hooks.flatMap(({ runInside }) => (runInside ? [enter((call) => runInside(step, call))] : [])),
    );
    end({ ok: true, value, ms: performance.now() - start });
    return value;
  } catch (error) {
    end({ ok: false, error: error as FlowError, ms: performance.now() - start });
    throw error;
  }
}

/** The step runs once, whatever the hook does. */
const enter =
  (runInside: (call: () => void) => void): RunInside =>
  (call) => {
    let result: Promise<unknown> | undefined;
    const once = () => (result ??= call());
    report(() => runInside(once));
    return once();
  };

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
  const undoErrors: FlowError[] = [];
  for (const undo of undos.splice(0).reverse()) {
    await undo().catch((undoError: FlowError) => undoErrors.push(undoError));
  }
  return withUndoErrors(error, undoErrors);
}

const builtIns = new WeakSet<object>();

/** Marks a step made by this library. Its name is set here because bundlers may rename functions. */
export function builtIn<Fn extends object>(name: string, step: Fn): Fn {
  builtIns.add(step);
  return Object.defineProperty(step, 'name', { value: name, configurable: true });
}
