/** What every step receives next to its input. */
export interface Run<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Aborted when the caller cancels the run, or when a sibling step in `all`/`each` fails. */
  readonly signal: AbortSignal;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /** Calls another step from inside this one, keeping the context, signal and path. */
  readonly to: <In, Out>(step: Step<In, Out, Context>) => (input: In) => Promise<Awaited<Out>>;
}

/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, run: Run<Context>) => Out;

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
    to: (step) => (input) => runStep(step, input, run, step.name || 'anonymous'),
  };
  return run;
}

/** Runs one step as a child of `parent`, and records where it failed if it throws. */
export async function runStep<In, Out, Context>(
  step: Step<In, Out, Context>,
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

/** Sets a function's name explicitly, because bundlers may rename the function itself. */
export function named<Fn extends object>(name: string, fn: Fn): Fn {
  return Object.defineProperty(fn, 'name', { value: name, configurable: true });
}
