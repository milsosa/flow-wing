import { selfStopping } from './internal/self-stopping.ts';
import { callStep, createScope } from './internal/run-step.ts';
import { callWithUndo } from './internal/call-with-undo.ts';
import { heldLocks, runningCalls } from './internal/locked.ts';
import { Slot } from './internal/slot.ts';
import { handOver, rollBack, undoList } from './internal/undo.ts';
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
  const input = new Slot<In>();
  return build(name, input, undefined, input);
}

/** One `.pipe()` or `.also()`. Flows that start with the same steps share them, so adding a step copies nothing. */
interface AddedStep<Context> {
  readonly before: AddedStep<Context> | undefined;
  readonly position: number;
  /** Takes its input from the slot of the step before it, and puts its output in its own. */
  readonly run: (scope: Scope<Context>) => Promise<void>;
}

function inOrder<Context>(newest: AddedStep<Context> | undefined): AddedStep<Context>[] {
  const steps: AddedStep<Context>[] = [];
  for (let step = newest; step; step = step.before) steps.push(step);
  return steps.reverse();
}

/** Makes a flow. Adding a step to it makes a new one, with these steps and then the new step. */
function build<In, Out, Context>(
  name: string,
  first: Slot<In>,
  newest: AddedStep<Context> | undefined,
  last: Slot<Out>,
): Flow<In, Out, Context> {
  const run = selfStopping(name, async (input: In, options: Partial<Scope<Context>> = {}): Promise<Awaited<Out>> => {
    const { signal = new AbortController().signal, path, hooks, engine, locks } = options;
    // Left out only when the flow declares no context: `Flow` requires it otherwise.
    const context = options.context as Context;
    const undos: UndoList = [];
    const scope = createScope({
      context,
      signal,
      path: path ?? [],
      hooks,
      engine,
      locks,
      [undoList]: undos,
      [runningCalls]: options[runningCalls],
      [heldLocks]: options[heldLocks],
    });
    try {
      // Started by a caller, not by another flow: run as a step, so that the hooks see the whole flow.
      if (!path) return await callStep(run, input, scope);

      first.put(scope, input);
      for (const step of inOrder(newest)) await step.run(scope);
      const output = await last.take(scope);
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
  ): Flow<In, Next, Context> => {
    const position = (newest?.position ?? 0) + 1;
    const { label, step, options } = readArgs(args, position);
    const next = new Slot<Next>();
    const runStep = async (scope: Scope<Context>) => {
      const input = last.take(scope);
      next.put(scope, choose(await callWithUndo(step, input, scope, label, options), input));
    };
    return build(name, first, { before: newest, position, run: runStep }, next);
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
    const [label, step, options = {}] = args;
    return { label, step, options };
  }
  const [step, options = {}] = args;
  return { label: step.name || `step ${position}`, step, options };
}

const hasName = <In, Out, Context>(args: AddArgs<In, Out, Context>): args is Named<In, Out, Context> =>
  typeof args[0] === 'string';
