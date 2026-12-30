import { builtIn, callStep, createRun } from './run.ts';
import type { Run, Step } from './run.ts';

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Run, 'signal' | 'path' | 'onStep'>> & { readonly context: Context };

type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];

/** An async function that can be extended with `.pipe()`. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;

  /**
   * Returns a new flow that passes this flow's output to `step`. This flow is not changed, so use the result.
   * @example const signup = flow<string>('signup').pipe(parseEmail).pipe('create user', createUser)
   */
  pipe<Next>(step: Step<Out, Next, Context>): Flow<In, Awaited<Next>, Context>;
  pipe<Next>(name: string, step: Step<Out, Next, Context>): Flow<In, Awaited<Next>, Context>;
}

type AnyStep = Step<unknown, unknown>;

function build(name: string, steps: readonly { label: string; step: AnyStep }[]): Flow<unknown, unknown> {
  const execute = async (input: unknown, options: Partial<RunOptions<unknown>> = {}): Promise<unknown> => {
    const { context, signal = new AbortController().signal, path = [name], onStep } = options;
    const run = createRun({ context, signal, path, ...(onStep && { onStep }) });
    let value = input;
    for (const { step, label } of steps) {
      value = await callStep(step, value, run, label);
    }
    return value;
  };

  const pipe = (...args: [step: AnyStep] | [name: string, step: AnyStep]) => {
    const [label, step] = args.length === 2 ? args : [args[0].name || `step ${steps.length + 1}`, args[0]];
    return build(name, [...steps, { label, step }]);
  };

  return Object.assign(builtIn(name, execute), { pipe }) as Flow<unknown, unknown>;
}

/**
 * Starts an empty flow. Declare its input, and the context its steps share if there is one.
 * A flow is an async function: call it with its input.
 * @example
 * const signup = flow<string, { db: Db }>('signup')
 *   .pipe(parseEmail)
 *   .pipe('create user', (email, { context }) => context.db.createUser(email));
 *
 * const user = await signup('ana@example.com', { context: { db } });
 */
export function flow<In = void, Context = unknown>(name = 'flow'): Flow<In, In, Context> {
  return build(name, []) as Flow<In, In, Context>;
}
