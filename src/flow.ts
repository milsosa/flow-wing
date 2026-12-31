import { keepOptions } from './internal/made-with.ts';
import { checkOptions } from './internal/options.ts';
import { selfStopping } from './internal/self-stopping.ts';
import { callStep, createScope } from './internal/run-step.ts';
import { handOver, rollBack, undoList } from './internal/undo.ts';
import type { UndoList } from './internal/undo.ts';
import type { Chain, Flow } from './types/flow.ts';
import type { StepOptions } from './types/options.ts';
import type { FlowScope, Scope, Step } from './types/step.ts';

/**
 * Makes a flow from an async function, which calls its steps with `run`. A flow is an async function too: call it with its
 * input. Everything else in it is ordinary code, and a flow can be a step of another flow.
 *
 * Options such as `timeout` count for the flow as a whole, wherever it is called.
 *
 * Only what is called with `run` shows in errors and hooks, is cancelled, and is undone. So put the work into steps.
 * @example
 * const signup = flow('signup', async (text: string, { run }: FlowScope<{ db: Db }>) => {
 *   const email = await run(parseEmail, text);
 *   return run(createUser, email);
 * });
 *
 * const user = await signup('jane@example.com', { context: { db } });
 */
export function flow<Out, In = void, Context = unknown>(
  name: string,
  fn: (input: In, scope: FlowScope<Context>) => Out,
  options?: StepOptions,
): Flow<In, Awaited<Out>, Context>;
/** Starts an empty flow, to extend with `.pipe()` and `.also()`. */
export function flow<In = void, Context = unknown>(name?: string): Chain<In, In, Context>;
export function flow<In, Out, Context>(
  name = 'flow',
  fn?: (input: In, scope: FlowScope<Context>) => Out,
  options?: StepOptions,
): Flow<In, Awaited<Out>, Context> | Chain<In, In, Context> {
  return fn ? fromFunction(name, fn, options) : build<In, In, Context>(name, 0, async (input) => ({ value: input }));
}

function fromFunction<In, Out, Context>(
  name: string,
  fn: (input: In, scope: FlowScope<Context>) => Out,
  stepOptions: StepOptions | undefined,
): Flow<In, Awaited<Out>, Context> {
  checkOptions(stepOptions);
  const run = async (input: In, options: Partial<Scope<Context>> = {}): Promise<Awaited<Out>> => {
    // Called by another flow, which has already made it a step.
    if (isScope(options)) return await fn(input, options);

    const { signal = new AbortController().signal, path = [], hooks } = options;
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = options.context as Context;
    return callStep(run, input, createScope({ context, signal, path, hooks }), { label: name });
  };
  keepOptions(run, stepOptions);
  return Object.defineProperty(run, 'name', { value: name });
}

/** Tells what a step receives from the options that a caller passes to a flow. */
const isScope = <Context>(options: Partial<Scope<Context>>): options is Scope<Context> => options.run !== undefined;

/**
 * Runs the steps of a flow. The output is in an object, because a promise can't hold a value that is like a promise itself,
 * such as a query builder: it would run the query.
 */
type RunSteps<In, Out, Context> = (input: In, scope: Scope<Context>) => Promise<{ readonly value: Out }>;

/** Makes a flow with `.pipe()` and `.also()`. Adding a step to it makes a new one, that runs these steps and then the new step. */
function build<In, Out, Context>(
  name: string,
  length: number,
  runSteps: RunSteps<In, Out, Context>,
): Chain<In, Out, Context> {
  const run = selfStopping(name, async (input: In, options: Partial<Scope<Context>> = {}): Promise<Awaited<Out>> => {
    const { signal = new AbortController().signal, path, hooks } = options;
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = options.context as Context;
    const undos: UndoList = [];
    const scope = createScope({ context, signal, path: path ?? [], hooks, [undoList]: undos });
    try {
      // Started by a caller, not by another flow: run as a step, so that the hooks see the whole flow.
      if (!path) return await callStep(run, input, scope, { label: name });

      const output = await (await runSteps(input, scope)).value;
      handOver(undos, options[undoList]);
      return output;
    } catch (error) {
      throw await rollBack(undos, error, scope.path);
    }
  });

  /** `choose` picks what the next step gets. */
  const add = <StepOut, Next>(
    args: AddArgs<Out, StepOut, Context>,
    choose: (output: Awaited<StepOut>, input: Out) => Next,
  ): Chain<In, Next, Context> => {
    const { label, step } = readArgs(args, length + 1);
    return build(name, length + 1, async (input, scope) => {
      await undefined; // Each step waits for the ones before it. This keeps thousands of them from filling the stack.
      const { value } = await runSteps(input, scope);
      return { value: choose(await callStep(step, value, scope, { label }), value) };
    });
  };

  return Object.assign(run, {
    pipe: <Next>(...args: AddArgs<Out, Next, Context>) => add(args, (output) => output),
    also: <Ignored>(...args: AddArgs<Out, Ignored, Context>) => add(args, (_, input) => input),
  });
}

/** What `.pipe()` and `.also()` accept: the name is optional. */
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
