import { assertStep, createRun, named, runStep } from './run.ts';
import type { RunOptions, StepFn } from './run.ts';

type RunArgs<Context> = unknown extends Context ? [options?: RunOptions<Context>] : [options: RunOptions<Context>];

/** An async function that can be extended with `.pipe()`. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;

  /** Returns a new flow that passes this flow's output to `step`. This flow is not changed. */
  pipe<Next>(step: StepFn<Out, Next, Context>): Flow<In, Awaited<Next>, Context>;
  pipe<Next>(name: string, step: StepFn<Out, Next, Context>): Flow<In, Awaited<Next>, Context>;
}

type AnyStep = StepFn<unknown, unknown, unknown>;

function build(name: string, steps: readonly { label: string; step: AnyStep }[]): Flow<unknown, unknown> {
  const execute = async (input: unknown, options: RunOptions<unknown> = {}): Promise<unknown> => {
    const { context, signal = new AbortController().signal, path = [name] } = options;
    const run = createRun(context, signal, path);
    let value = input;
    for (const { step, label } of steps) {
      value = await runStep(step, value, run, label);
    }
    return value;
  };

  const pipe = (...args: [step: AnyStep] | [name: string, step: AnyStep]) => {
    const step = args.length === 2 ? args[1] : args[0];
    const label = (args.length === 2 ? args[0] : step?.name) || `step ${steps.length + 1}`;
    assertStep(step, label);
    return build(name, [...steps, { label, step }]);
  };

  return Object.assign(named(name, execute), { pipe }) as Flow<unknown, unknown>;
}

/**
 * Starts an empty flow. Declare its input, and the context its steps share if there is one:
 * `flow<string, { db: Db }>('signup')`.
 */
export function flow<In = void, Context = unknown>(name = 'flow'): Flow<In, In, Context> {
  return build(name, []) as Flow<In, In, Context>;
}
