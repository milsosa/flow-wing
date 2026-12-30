import type { Scope, Step } from './step.ts';

/** An async function that can be extended with `.pipe()`. */
export interface Flow<In, Out, Context = unknown> {
  (input: In, ...args: RunArgs<Context>): Promise<Awaited<Out>>;

  /**
   * Returns a new flow that passes this flow's output to `step`. This flow is not changed, so use the result.
   * @example const signup = flow<string>('signup').pipe(parseEmail).pipe('create user', createUser)
   */
  pipe<Next>(step: Step<Out, Next, Context>): Flow<In, Awaited<Next>, Context>;
  pipe<Next>(name: string, step: Step<Out, Next, Context>): Flow<In, Awaited<Next>, Context>;
}

/** What the caller passes to a flow. A flow that declares a context requires it. */
export type RunOptions<Context> = Partial<Pick<Scope, 'signal' | 'path'>> & {
  readonly context: Context;
};

/** The options can only be left out when the flow declares no context. */
type RunArgs<Context> = unknown extends Context
  ? [options?: Partial<RunOptions<Context>>]
  : [options: RunOptions<Context>];
