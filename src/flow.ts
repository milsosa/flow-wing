import { builtIn, callStep, createScope, FlowError, rollBack, undoList } from './run.ts';
import type { Scope, Step, UndoList } from './run.ts';

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'signal' | 'path' | 'hooks' | 'engine'>> & {
  readonly context: Context;
};

type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];

export interface StepOptions<In, Out, Context> {
  /**
   * Undoes the step if the flow fails later. It gets the step's input, and its output as `scope.output`.
   * It also runs when the step itself failed or was cut short, because it may still have done its work:
   * `output` is undefined then. So it must be safe to run when there is nothing to undo.
   */
  readonly undo?: (input: In, scope: Scope<Context> & { readonly output: Out | undefined }) => unknown;
}

/** An async function that can be extended with `.pipe()` and `.do()`. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;

  /**
   * Returns a new flow that passes this flow's output to `step`. This flow is not changed, so use the result.
   * @example const signup = flow<string>('signup').pipe(parseEmail).pipe('create user', createUser)
   * @example flow<Order>('order').pipe('charge', chargeCard, { undo: refundCard }).pipe('ship', ship)
   */
  pipe<Next>(
    step: Step<Out, Next, Context>,
    options?: StepOptions<Out, Awaited<Next>, Context>,
  ): Flow<In, Awaited<Next>, Context>;
  pipe<Next>(
    name: string,
    step: Step<Out, Next, Context>,
    options?: StepOptions<Out, Awaited<Next>, Context>,
  ): Flow<In, Awaited<Next>, Context>;

  /**
   * Runs a step for what it does, and ignores what it returns: the next step gets the same input as this one.
   * Otherwise it's like `.pipe()`: the flow waits for the step, fails if it fails, and can undo it.
   * @example flow<Order>('order').do(reserveStock).do(chargeCard).pipe(ship) // each one gets the order
   */
  do<Ignored>(
    step: Step<Out, Ignored, Context>,
    options?: StepOptions<Out, Awaited<Ignored>, Context>,
  ): Flow<In, Out, Context>;
  do<Ignored>(
    name: string,
    step: Step<Out, Ignored, Context>,
    options?: StepOptions<Out, Awaited<Ignored>, Context>,
  ): Flow<In, Out, Context>;
}

type AnyStep = Step<unknown, unknown>;
type AnyOptions = StepOptions<unknown, unknown, unknown>;
type AnyRunOptions = Partial<Scope>;

interface NamedStep extends AnyOptions {
  readonly label: string;
  readonly step: AnyStep;
  /** Whether the next step gets this step's output, or the same input. */
  readonly passOn: 'output' | 'input';
}

function build(name: string, steps: readonly NamedStep[]): Flow<unknown, unknown> {
  const execute = async (input: unknown, options: AnyRunOptions = {}): Promise<unknown> => {
    const { context, signal = new AbortController().signal, path, hooks, engine, [undoList]: parentUndos } = options;
    const undos: UndoList = [];
    const scope = createScope({ context, signal, path: path ?? [], hooks, engine, [undoList]: undos });

    try {
      // Started by a caller, not by another flow: run as a step, so that the hooks see the whole flow.
      if (!path) return await callStep(self, input, scope);

      let value = input;
      for (const { label, step, undo, passOn } of steps) {
        const output = await callWithUndo(step, value, scope, label, undo);
        if (passOn === 'output') value = output;
      }
      // The flow around this one can still fail, and then has to undo these steps too.
      parentUndos?.push(...undos);
      return value;
    } catch (error) {
      throw await rollBack(undos, error as FlowError);
    }
  };

  const add =
    (passOn: NamedStep['passOn']) =>
    (...args: [step: AnyStep, options?: AnyOptions] | [name: string, step: AnyStep, options?: AnyOptions]) => {
      const [label, step, options] =
        typeof args[0] === 'string'
          ? (args as [string, AnyStep, AnyOptions?])
          : ([args[0].name || `step ${steps.length + 1}`, ...args] as [string, AnyStep, AnyOptions?]);
      return build(name, [...steps, { ...options, label, step, passOn }]);
    };

  const self = Object.assign(builtIn(name, execute), { pipe: add('output'), do: add('input') }) as Flow<
    unknown,
    unknown
  >;
  return self;
}

async function callWithUndo(step: AnyStep, input: unknown, scope: Scope, label: string, undo: AnyOptions['undo']) {
  if (!undo) return callStep(step, input, scope, label);

  let output: unknown = undefined; // stays so if the step fails
  scope[undoList]?.push(() => {
    // Undoing has to work after the run was cancelled, so it gets a signal of its own.
    const undoScope = createScope({ ...scope, signal: new AbortController().signal, [undoList]: [] });
    return callStep((_, stepScope) => undo(input, { ...stepScope, output }), input, undoScope, `undo ${label}`, 'undo');
  });
  // This undo covers the whole step, so the undos of the steps inside it are not needed once it's done.
  output = await callStep(step, input, createScope({ ...scope, [undoList]: [] }), label);
  return output;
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
