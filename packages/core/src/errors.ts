/** What went wrong, also when something else than an error was thrown. */
export const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Every failure inside a flow rejects with this. `cause` is what the step threw, or why the run was cancelled. */
export class FlowError extends Error {
  readonly path: readonly string[];
  /** The undo steps that failed too, so what they should have undone is still there. */
  readonly undoErrors: readonly FlowError[];

  constructor(path: readonly string[], cause: unknown, undoErrors: readonly FlowError[] = undoErrorsOf(cause)) {
    // The message of the cause already mentions its own.
    const unmentioned = undoErrors.filter((error) => !undoErrorsOf(cause).includes(error));
    super(
      `${path.join(' > ')}: ${messageOf(cause)}${unmentioned.map(({ message }) => `; could not undo: ${message}`).join('')}`,
      {
        cause,
      },
    );
    this.name = 'FlowError';
    this.path = path;
    this.undoErrors = undoErrors;
  }
}

export const undoErrorsOf = (error: unknown) => (error instanceof FlowError ? error.undoErrors : []);

/** Records where a step failed, unless a step inside it has already recorded that more precisely. */
export const toFlowError = (cause: unknown, path: readonly string[]) =>
  isErrorFrom(cause, path) ? cause : new FlowError(path, cause);

/** Whether an error comes from the step at `path`, or from a step inside it. */
export const isErrorFrom = (cause: unknown, path: readonly string[]): cause is FlowError =>
  cause instanceof FlowError && path.every((part, i) => cause.path[i] === part);

/** The error to reject with. After a cancel, any error is only a result of it, unless a step recorded it. */
export const errorToRejectWith = (cause: unknown, signal: AbortSignal, path: readonly string[]) =>
  toFlowError(signal.aborted && !isErrorFrom(cause, path) ? signal.reason : cause, path);

/** Adds failed undos from elsewhere to an error, so that none of them goes unnoticed. */
export function addUndoErrors(error: FlowError, otherUndoErrors: readonly FlowError[]): FlowError {
  const undoErrors = new Set([...error.undoErrors, ...otherUndoErrors]);
  return undoErrors.size > error.undoErrors.length ? new FlowError(error.path, error.cause, [...undoErrors]) : error;
}
