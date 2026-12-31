import type { Scope, Step } from './step.ts';

/** An async function that can be extended with `.pipe()` and `.also()`. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Awaited<Out>>;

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
   * @example flow<Order>('order').also(reserveStock).also(chargeCard).pipe(ship) // each one gets the order
   */
  also<Ignored>(
    step: Step<Out, Ignored, Context>,
    options?: StepOptions<Out, Awaited<Ignored>, Context>,
  ): Flow<In, Out, Context>;
  also<Ignored>(
    name: string,
    step: Step<Out, Ignored, Context>,
    options?: StepOptions<Out, Awaited<Ignored>, Context>,
  ): Flow<In, Out, Context>;
}

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'signal' | 'path' | 'hooks' | 'engine' | 'locks'>> & {
  readonly context: Context;
};

/** The options can only be left out when the flow declares no context. */
type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];

/** What `.pipe()` and `.also()` take after the step. */
export interface StepOptions<In, Out, Context> {
  /**
   * Names a lock to hold while this step runs, so that no other step with that name runs at the same time.
   * Undoing the step takes the same lock.
   * @example { lock: (order) => `account:${order.accountId}` }
   */
  readonly lock?: (input: In) => string;
  /**
   * Undoes the step if the flow fails later. It gets the step's input, and its output as `scope.output`.
   * It also runs when the step itself failed or was cut short, because it may still have done its work:
   * `output` is undefined then. So it must be safe to run when there is nothing to undo.
   */
  readonly undo?: (input: In, scope: Scope<Context> & { readonly output: Out | undefined }) => unknown;
}
