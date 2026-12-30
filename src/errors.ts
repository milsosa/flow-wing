/** Every failure inside a flow rejects with this. `cause` is what the step threw, or why the run was cancelled. */
export class FlowError extends Error {
  /** Where it failed, from the outermost flow inwards. */
  readonly path: readonly string[];

  constructor(path: readonly string[], cause: unknown) {
    super(`${path.join(' > ')}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'FlowError';
    this.path = path;
  }
}

/** Records where a step failed, unless a step inside it has already recorded that more precisely. */
export const toFlowError = (cause: unknown, path: readonly string[]) =>
  isFrom(cause, path) ? cause : new FlowError(path, cause);

/** Whether an error comes from the step at `path`, or from a step inside it. */
export const isFrom = (cause: unknown, path: readonly string[]): cause is FlowError =>
  cause instanceof FlowError && path.every((part, i) => cause.path[i] === part);
