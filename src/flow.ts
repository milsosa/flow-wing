import type { FlowError } from './errors.ts';
import { builtIn } from './internal/built-in.ts';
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
  return build(name, []) as Flow<In, In, Context>;
}

// Inside a flow the types of its steps are unknown. `Flow` checks them where the steps are added.
type AnyFlow = Flow<unknown, unknown>;
type AnyStep = Step<unknown, unknown>;
type AnyOptions = StepOptions<unknown, unknown, unknown>;

interface FlowStep extends AnyOptions {
  readonly label: string;
  readonly step: AnyStep;
  /** Whether the next step gets this step's output, or the same input. */
  readonly passOn: 'output' | 'input';
}

/** Makes a flow of these steps. Adding a step builds a new one. */
function build(name: string, steps: readonly FlowStep[]): AnyFlow {
  const add =
    (passOn: FlowStep['passOn']) =>
    (...args: AddArgs) =>
      build(name, [...steps, { ...readArgs(args, steps.length + 1), passOn }]);

  const self = builtIn(name, async (input: unknown, options: Partial<Scope> = {}): Promise<unknown> => {
    const { context, signal = new AbortController().signal, path, hooks, engine } = options;
    const undos: UndoList = [];
    const scope = createScope({ context, signal, path: path ?? [], hooks, engine, [undoList]: undos });
    try {
      // Started by a caller, not by another flow: run as a step, so that the hooks see the whole flow.
      if (!path) return await callStep(self, input, scope);

      const output = await runInOrder(steps, input, scope);
      // The flow around this one can still fail, and then has to undo these steps too.
      options[undoList]?.push(...undos);
      return output;
    } catch (error) {
      throw await rollBack(undos, error as FlowError);
    }
  });
  return Object.assign(self, { pipe: add('output'), do: add('input') }) as AnyFlow;
}

async function runInOrder(steps: readonly FlowStep[], input: unknown, scope: Scope): Promise<unknown> {
  let value = input;
  for (const { label, step, undo, passOn } of steps) {
    const output = await callWithUndo(step, value, scope, label, undo);
    if (passOn === 'output') value = output;
  }
  return value;
}

/** What `.pipe()` and `.do()` accept: the name is optional. */
type AddArgs = [step: AnyStep, options?: AnyOptions] | [name: string, step: AnyStep, options?: AnyOptions];

function readArgs(args: AddArgs, position: number): Omit<FlowStep, 'passOn'> {
  if (typeof args[0] === 'string') {
    const [label, step, options] = args as [string, AnyStep, AnyOptions?];
    return { ...options, label, step };
  }
  const [step, options] = args as [AnyStep, AnyOptions?];
  return { ...options, label: step.name || `step ${position}`, step };
}
