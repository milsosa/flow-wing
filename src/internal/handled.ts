import type { FlowError } from '../errors.ts';

/** The failures that `attempt` turned into a value, and the path of the step that failed. */
const handled = new WeakMap<object, { error: FlowError; path: readonly string[] }>();

export const markHandled = (value: object, error: FlowError, path: readonly string[]) =>
  handled.set(value, { error, path });

/**
 * The error of a step that ended well only because `attempt` handled its failure. The path tells it from the steps around it,
 * which may return the same value but didn't fail.
 */
export function handledError(value: unknown, path: readonly string[]): FlowError | undefined {
  const found = typeof value === 'object' && value !== null ? handled.get(value) : undefined;
  return found?.path === path ? found.error : undefined;
}
