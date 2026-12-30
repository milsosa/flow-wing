import { callStep, createScope } from './internal/run-step.ts';
import { selfStopping } from './internal/self-stopping.ts';
import type { Flow } from './types/flow.ts';
import type { Scope, Step } from './types/step.ts';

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
  return build<In, In, Context>(name, 0, async (input) => ({ value: input }));
}

/**
 * Runs the steps of a flow. The output is in an object, because a promise can't hold a value that is like a promise itself,
 * such as a query builder: it would run the query.
 */
type RunSteps<In, Out, Context> = (input: In, scope: Scope<Context>) => Promise<{ readonly value: Out }>;

/** Makes a flow. Adding a step to it makes a new one, that runs these steps and then the new step. */
function build<In, Out, Context>(
  name: string,
  length: number,
  runSteps: RunSteps<In, Out, Context>,
): Flow<In, Out, Context> {
  const run = selfStopping(name, async (input: In, options: Partial<Scope<Context>> = {}): Promise<Awaited<Out>> => {
    const { signal = new AbortController().signal, path } = options;
    // The context is left out only when the flow declares none: `Flow` requires it otherwise.
    const scope = createScope({ context: options.context as Context, signal, path: path ?? [] });
    // Started by a caller, not by another flow: run as a step, so that errors name the flow.
    if (!path) return callStep(run, input, scope);
    const { value } = await runSteps(input, scope);
    return await value;
  });

  return Object.assign(run, {
    pipe: <Next>(...args: AddArgs<Out, Next, Context>) => {
      const { label, step } = readArgs(args, length + 1);
      return build<In, Awaited<Next>, Context>(name, length + 1, async (input, scope) => {
        await undefined; // Each step waits for the ones before it. This keeps thousands of them from filling the stack.
        const { value } = await runSteps(input, scope);
        return { value: await callStep(step, value, scope, label) };
      });
    },
  });
}

/** What `.pipe()` accepts: the name is optional. */
type AddArgs<In, Out, Context> = Unnamed<In, Out, Context> | Named<In, Out, Context>;
type Unnamed<In, Out, Context> = [step: Step<In, Out, Context>];
type Named<In, Out, Context> = [name: string, ...Unnamed<In, Out, Context>];

function readArgs<In, Out, Context>(args: AddArgs<In, Out, Context>, position: number) {
  if (hasName(args)) {
    const [label, step] = args;
    return { label, step };
  }
  const [step] = args;
  return { label: step.name || `step ${position}`, step };
}

const hasName = <In, Out, Context>(args: AddArgs<In, Out, Context>): args is Named<In, Out, Context> =>
  typeof args[0] === 'string';
