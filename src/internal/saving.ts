import { toFlowError } from '../errors.ts';
import type { SaveWith } from '../types/flow.ts';
import type { Scope } from '../types/step.ts';

/** Where a scope keeps how the steps of its run are saved. */
export const savePoint = Symbol('savePoint');
export interface SavePoint {
  readonly saveWith: SaveWith;
  /** The name that the step is saved under. */
  readonly name: string;
  /** How often it called each step so far. */
  readonly callCounts: Map<string, number>;
}

export const makeSavePoint = (saveWith: SaveWith, path: readonly string[]): SavePoint => ({
  saveWith,
  name: path.join(' > '),
  callCounts: new Map(),
});

/**
 * Names a step that is called now, inside the step around it, so that no two get the same name. Only the calls of that one step
 * are counted, or the name would depend on how fast other steps are, and a run would carry on with the outputs of others.
 */
export function nextSavePoint(
  { [savePoint]: outer }: Pick<Scope, typeof savePoint>,
  label: string,
): SavePoint | undefined {
  if (!outer) return undefined;
  const { saveWith, name, callCounts } = outer;
  const count = (callCounts.get(label) ?? 0) + 1;
  callCounts.set(label, count);
  return makeSavePoint(saveWith, [...(name ? [name] : []), count === 1 ? label : `${label} #${count}`]);
}

/** Does the work of a step through the `saveWith` of the run, if it has one. */
export async function runWithSaving<Out>(
  { path, [savePoint]: point }: Pick<Scope, 'path' | typeof savePoint>,
  work: () => Promise<Out>,
): Promise<Out> {
  if (!point) return work();
  const run = () =>
    work().catch((error: unknown) => {
      const { cause, path: errorPath, undoErrors } = toFlowError(error, path);
      // The path is added again below, unless the error says more than that.
      throw errorPath.length === path.length && undoErrors.length === 0 ? cause : error;
    });
  try {
    return trustOutputType(await point.saveWith(point.name, run));
  } catch (error) {
    throw toFlowError(error, path);
  }
}

/** The one place where a value comes from outside the types, such as an output that was saved. */
export const trustOutputType = <Out>(output: unknown) => output as Out;
