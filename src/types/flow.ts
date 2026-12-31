import type { Scope, Step } from './step.ts';

/** An async function. Call it with its input, or let another flow `run` it as a step. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Out>;
}

/** A flow that can be extended with `.pipe()` and `.also()`. */
export interface Chain<In, Out, Context = unknown> extends Flow<In, Awaited<Out>, Context> {
  /**
   * Returns a new flow that passes this flow's output to `step`. This flow is not changed, so use the result.
   * @example const signup = flow<string>('signup').pipe(parseEmail).pipe('create user', createUser)
   * @example flow<Order>('order').pipe('charge', withUndo(chargeCard, refundCard)).pipe('ship', ship)
   */
  pipe<Next>(step: Step<Out, Next, Context>): Chain<In, Awaited<Next>, Context>;
  pipe<Next>(name: string, step: Step<Out, Next, Context>): Chain<In, Awaited<Next>, Context>;

  /**
   * Runs a step for what it does, and ignores what it returns: the next step gets the same input as this one.
   * Otherwise it's like `.pipe()`: the flow waits for the step, fails if it fails, and can undo it.
   * @example flow<Order>('order').also(reserveStock).also(chargeCard).pipe(ship) // each one gets the order
   */
  also<Ignored>(step: Step<Out, Ignored, Context>): Chain<In, Out, Context>;
  also<Ignored>(name: string, step: Step<Out, Ignored, Context>): Chain<In, Out, Context>;
}

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'signal' | 'path' | 'hooks'>> & {
  readonly context: Context;
};

/** The options can only be left out when the flow declares no context. */
type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];
