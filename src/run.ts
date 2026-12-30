/** What every step receives next to its input. */
export interface Run<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Aborted when the caller cancels the run, or when a sibling step in `all`/`each` fails. */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Called when any step starts and ends, for logs, timings and tracing. It must not throw. */
  readonly onStep?: (event: StepEvent) => void;
  /**
   * Calls another step from inside this one, keeping the context, signal and path.
   * @example flow<User>().pipe((user, { to }) => (user.isPro ? to(proSetup)(user) : to(freeSetup)(user)))
   */
  readonly to: <In, Out>(step: Step<In, Out, Context>) => (input: In) => Promise<Awaited<Out>>;
}

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, run: Run<Context>) => Out;

export type StepEvent = { readonly path: readonly string[] } & (
  | { readonly type: 'start' }
  | { readonly type: 'success'; readonly ms: number; readonly output: unknown }
  | { readonly type: 'failure'; readonly ms: number; readonly error: FlowError }
);

/** Every failure inside a flow rejects with this. `cause` is what the step threw, or why the run was cancelled. */
export class FlowError extends Error {
  readonly path: readonly string[];

  constructor(path: readonly string[], cause: unknown) {
    super(`${path.join(' > ')}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'FlowError';
    this.path = path;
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

/** Runs one step as a child of `parent`, reports it, and records where it failed if it throws. */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Run<Context>,
  label = step.name || 'anonymous',
): Promise<Awaited<Out>> {
  const { signal, onStep } = parent;
  const path = [...parent.path, label];
  const children = new Set<Promise<unknown>>();
  const run = createRun({ ...parent, path }, children);

  const start = performance.now();
  onStep?.({ type: 'start', path });
  try {
    signal.throwIfAborted();
    const result = step(input, run);
    // Built-in steps stop by themselves, because the steps inside them do.
    const canHang = result instanceof Promise && !builtIns.has(step);
    const output = await (canHang ? untilAborted(result, signal, children) : result);
    signal.throwIfAborted();
    onStep?.({ type: 'success', path, ms: performance.now() - start, output });
    return output;
  } catch (cause) {
    const error = locate(signal.aborted ? signal.reason : cause, cause, path);
    onStep?.({ type: 'failure', path, ms: performance.now() - start, error });
    throw error;
  }
}

/** Keeps the error of a nested step, which has a more precise path. Wraps anything else. */
function locate(reason: unknown, thrown: unknown, path: readonly string[]): FlowError {
  const isNested = thrown instanceof FlowError && path.every((part, i) => thrown.path[i] === part);
  return isNested ? thrown : new FlowError(path, reason);
}

/** Settles like `output`, unless the run is cancelled first: JavaScript can't stop a running function. */
function untilAborted<Out>(output: Out, signal: AbortSignal, children: Set<Promise<unknown>>): Promise<Awaited<Out>> {
  return new Promise((resolve, reject) => {
    // The children are being cancelled too, and their errors say more precisely where.
    const cancel = () => Promise.all(children).then(() => reject(signal.reason), reject);
    if (signal.aborted) cancel(); // the step itself cancelled the run
    signal.addEventListener('abort', cancel, { once: true });
    Promise.resolve(output)
      .finally(() => signal.removeEventListener('abort', cancel))
      .then(resolve as (value: Out) => void, reject);
  });
}

const builtIns = new WeakSet<object>();

/** Marks a step made by this library. Its name is set here because bundlers may rename functions. */
export function builtIn<Fn extends object>(name: string, step: Fn): Fn {
  builtIns.add(step);
  return Object.defineProperty(step, 'name', { value: name, configurable: true });
}
