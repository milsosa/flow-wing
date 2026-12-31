import { toFlowError } from '../errors.ts';
import type { SaveWith } from '../types/flow.ts';
import type { Scope } from '../types/step.ts';

/** Where a scope keeps how the steps of its run are saved. */
export const saving = Symbol('saving');
export interface Saving {
  readonly saveWith: SaveWith;
  /** The name that the step is saved under. */
  readonly name: string;
  /** How often it called each step so far. */
  readonly calls: Map<string, number>;
}

export const startSaving = (saveWith: SaveWith, path: readonly string[]): Saving => ({
  saveWith,
  name: path.join(' > '),
  calls: new Map(),
});

/**
 * Names a step that is called now, inside the step around it, so that no two get the same name. Only the calls of that one step
 * are counted, or the name would depend on how fast other steps are, and a run would carry on with the outputs of others.
 */
export function savingOf({ [saving]: around }: Pick<Scope, typeof saving>, label: string): Saving | undefined {
  if (!around) return undefined;
  const { saveWith, name, calls } = around;
  const count = (calls.get(label) ?? 0) + 1;
  calls.set(label, count);
  return startSaving(saveWith, [...(name ? [name] : []), count === 1 ? label : `${label} #${count}`]);
}

/** Does the work of a step through the `saveWith` of the run, if it has one. */
export async function saved<Out>(
  { path, [saving]: how }: Pick<Scope, 'path' | typeof saving>,
  work: () => Promise<Out>,
): Promise<Out> {
  if (!how) return work();
  const run = () =>
    work().catch((error: unknown) => {
      const { cause, path: place, undoErrors } = toFlowError(error, path);
      // The path is added again below, unless the error says more than that.
      throw place.length === path.length && undoErrors.length === 0 ? cause : error;
    });
  try {
    return fromElsewhere(await how.saveWith(how.name, run));
  } catch (error) {
    throw toFlowError(error, path);
  }
}

/** The one place where a value comes from outside the types, such as an output that was saved. */
export const fromElsewhere = <Out>(output: unknown) => output as Out;
