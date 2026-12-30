/** What every step receives next to its input. */
export interface Run<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Aborted when the caller cancels the run, or when a sibling step in `all`/`each` fails. */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /**
   * Calls another step from inside this one, keeping the context, signal and path.
   * Use it to choose a step at run time: `isPro ? to(proSetup)(user) : to(freeSetup)(user)`.
   */
  readonly to: <In, Out>(step: StepFn<In, Out, Context>) => (input: In) => Promise<Awaited<Out>>;
}

/** Any function from an input to an output, sync or async. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, run: Run<Context>) => Out | Promise<Out>;

/**
 * How the library accepts steps: `Out` is the raw return type, unwrapped later with `Awaited`.
 * That lets a step return several different promises, as the branches of a `match` do.
 */
export type StepFn<In, Out, Context> = (input: In, run: Run<Context>) => Out;

/** What the caller passes to a flow. `context` is only required when the flow declares one. */
export type RunOptions<Context> = Partial<Pick<Run, 'signal' | 'path'>> &
  (unknown extends Context ? { readonly context?: Context } : { readonly context: Context });

/** Every failure inside a flow rejects with this. `cause` is whatever the step threw. */
export class FlowError extends Error {
  readonly path: readonly string[];

  constructor(path: readonly string[], cause: unknown) {
    super(`${path.join(' > ')}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'FlowError';
    this.path = path;
  }
}

export function createRun<Context>(context: Context, signal: AbortSignal, path: readonly string[]): Run<Context> {
  const run: Run<Context> = {
    context,
    signal,
    path,
    to(step) {
      const label = step?.name || 'anonymous';
      assertStep(step, label);
      return (input) => runStep(step, input, run, label);
    },
  };
  return run;
}

/** Runs one step under `label`, and records where it failed if it throws. */
export async function runStep<In, Out, Context>(
  step: StepFn<In, Out, Context>,
  input: In,
  parent: Run<Context>,
  label: string,
): Promise<Awaited<Out>> {
  const path = [...parent.path, label];
  try {
    parent.signal.throwIfAborted();
    return await step(input, createRun(parent.context, parent.signal, path));
  } catch (error) {
    // A nested step already recorded a more precise path below this one.
    if (error instanceof FlowError && path.every((part, i) => error.path[i] === part)) throw error;
    throw new FlowError(path, error);
  }
}

export function assertStep(step: unknown, label: string): void {
  if (typeof step !== 'function') {
    throw new TypeError(`Step "${label}" must be a function, got ${step === null ? 'null' : typeof step}`);
  }
}

/** Sets a function's name explicitly, because bundlers may rename the function itself. */
export function named<Fn extends object>(name: string, fn: Fn): Fn {
  return Object.defineProperty(fn, 'name', { value: name, configurable: true });
}
