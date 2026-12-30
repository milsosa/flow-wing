/** Any function, sync or async, that takes an input. Flows are steps too. */
export type Step<In, Out, Context = unknown> = (input: In, scope: Scope<Context>) => Out;

/** What every step receives next to its input. */
export interface Scope<Context = unknown> {
  /** The value given as `context` when the flow was started, shared by every step. */
  readonly context: Context;
  /** Where this step sits, from the outermost flow inwards. */
  readonly path: readonly string[];
  /**
   * Calls another step from inside this one, keeping the context and path.
   * @example flow<User>().pipe((user, { run }) => run(user.isPro ? proSetup : freeSetup, user))
   */
  readonly run: <In, Out>(step: Step<In, Out, Context>, input: In) => Promise<Awaited<Out>>;
}
