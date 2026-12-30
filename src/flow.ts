import { selfStopping } from './internal/self-stopping.ts';
import { callStep, createScope } from './internal/run-step.ts';
import { callWithUndo, rollBack, undoList } from './internal/undo.ts';
import type { UndoList } from './internal/undo.ts';
import type { Flow, StepOptions } from './types/flow.ts';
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
    const { signal = new AbortController().signal, path, hooks, engine } = options;
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = options.context as Context;
    const undos: UndoList = [];
    const scope = createScope({ context, signal, path: path ?? [], hooks, engine, [undoList]: undos });
    try {
      // Started by a caller, not by another flow: run as a step, so that the hooks see the whole flow.
      if (!path) return await callStep(run, input, scope);

      const output = await (await runSteps(input, scope)).value;
      // The flow around this one can still fail, and then has to undo these steps too.
      options[undoList]?.push(...undos);
      return output;
    } catch (error) {
      throw await rollBack(undos, error, scope.path);
    }
  });

  /** `choose` picks what the next step gets. */
  const add = <StepOut, Next>(
    args: AddArgs<Out, StepOut, Context>,
    choose: (output: Awaited<StepOut>, input: Out) => Next,
  ): Flow<In, Next, Context> => {
    const { label, step, undo } = readArgs(args, length + 1);
    return build(name, length + 1, async (input, scope) => {
      await undefined; // Each step waits for the ones before it. This keeps thousands of them from filling the stack.
      const { value } = await runSteps(input, scope);
      return { value: choose(await callWithUndo(step, value, scope, label, undo), value) };
    });
  };

  return Object.assign(run, {
    pipe: <Next>(...args: AddArgs<Out, Next, Context>) => add(args, (output) => output),
    also: <Ignored>(...args: AddArgs<Out, Ignored, Context>) => add(args, (_, input) => input),
  });
}

/** What `.pipe()` and `.also()` accept: the name is optional. */
type AddArgs<In, Out, Context> = Unnamed<In, Out, Context> | Named<In, Out, Context>;
type Unnamed<In, Out, Context> = [step: Step<In, Out, Context>, options?: StepOptions<In, Awaited<Out>, Context>];
type Named<In, Out, Context> = [name: string, ...Unnamed<In, Out, Context>];

function readArgs<In, Out, Context>(args: AddArgs<In, Out, Context>, position: number) {
  if (hasName(args)) {
    const [label, step, options] = args;
    return { label, step, undo: options?.undo };
  }
  const [step, options] = args;
  return { label: step.name || `step ${position}`, step, undo: options?.undo };
}

const hasName = <In, Out, Context>(args: AddArgs<In, Out, Context>): args is Named<In, Out, Context> =>
  typeof args[0] === 'string';
