/** What every step receives next to its input. */
export interface Run<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Aborted when the caller cancels the run, or when a sibling step in `all`/`each` fails. */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Functions that wrap every step, given by the caller. The first one is the outermost. */
  readonly middleware?: readonly Middleware[] | undefined;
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
  readonly path: readonly string[];
  /** `undo` when the step is undoing another one. */
  readonly kind: 'step' | 'undo';
  readonly input: unknown;
}

/**
 * Code that runs around every step, like middleware in a web framework: do something, call `next()` to run the step,
 * do something after. What you return becomes the step's output, so you can also skip a step by not calling `next`.
 * @example
 * const log: Middleware = async ({ path }, next) => {
 *   console.log('start', path.join(' > '));
 *   const output = await next();
 *   console.log('done', path.join(' > '));
 *   return output;
 * };
 */
export type Middleware = (step: StepInfo, next: () => Promise<unknown>) => Promise<unknown>;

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

/** Runs one step as a child of `parent`, and records where it failed if it throws. */
export async function callStep<In, Out, Context>(
  step: Step<In, Out, Context>,
  input: In,
  parent: Run<Context>,
  label = step.name || 'anonymous',
  kind: StepInfo['kind'] = 'step',
): Promise<Awaited<Out>> {
  const { signal, middleware = [] } = parent;
  const path = [...parent.path, label];
  const children = new Set<Promise<unknown>>();
  const run = createRun({ ...parent, path }, children);

  const runStep = async (): Promise<unknown> => {
    signal.throwIfAborted();
    const result = step(input, run);
    // Built-in steps stop by themselves, because the steps inside them do.
    if (builtIns.has(step)) return result;
    const output = await (result instanceof Promise ? untilAborted(result, signal, children) : result);
    signal.throwIfAborted();
    return output;
  };

  // The last middleware wraps the step, the one before wraps that, and so on.
  const wrapped = middleware.reduceRight<() => Promise<unknown>>(
    (next, wrap) => async () => wrap({ path, kind, input }, next),
    runStep,
  );

  try {
    return (await wrapped()) as Awaited<Out>;
  } catch (error) {
    // Steps started through `to` may still be running, and have to be undone too once they're done.
    await Promise.allSettled(children);
    // A nested step already recorded a more precise path below this one.
    if (error instanceof FlowError && path.every((part, i) => error.path[i] === part)) throw error;
    throw new FlowError(path, signal.aborted ? signal.reason : error);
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
