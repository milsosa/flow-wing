import { messageOf, toFlowError } from '../errors.ts';
import type { Journal, JournalStep } from '../types/flow.ts';
import type { StepInfo } from '../types/hooks.ts';
import type { Scope } from '../types/step.ts';

/** Where a scope keeps its place in the journal of the run. */
export const journalPlace = Symbol('journalPlace');
export interface JournalPlace extends Pick<JournalStep, 'name' | 'position'> {
  readonly journal: Journal;
  /** How often it called each step so far. */
  readonly callCounts: Map<string, number>;
  /** How many calls that is together. */
  calls: number;
}

const makePlace = (journal: Journal, name: string, position: string): JournalPlace => ({
  journal,
  name,
  position,
  callCounts: new Map(),
  calls: 0,
});

/** The place of a whole run, around its first flow. */
export const startJournal = (journal: Journal | undefined, path: readonly string[]) =>
  journal && makePlace(journal, path.join(' > '), '');

/**
 * Gives a step that is called now its place, inside the step around it, so that no two get the same one. Only the calls of that one
 * step are counted, or the place would depend on how fast other steps are, and a run would carry on with the outputs of others.
 */
export function nextPlace(
  { [journalPlace]: outer }: Pick<Scope, typeof journalPlace>,
  label: string,
): JournalPlace | undefined {
  if (!outer) return undefined;
  const count = (outer.callCounts.get(label) ?? 0) + 1;
  outer.callCounts.set(label, count);
  outer.calls++;
  return makePlace(
    outer.journal,
    inside(outer.name, ' > ', count === 1 ? label : `${label} #${count}`),
    inside(outer.position, '.', `${outer.calls}`),
  );
}

const inside = (outer: string, separator: string, own: string) => (outer ? `${outer}${separator}${own}` : own);

/** What a journal saves of a step: how it ended, as plain data. */
type StepRecord =
  | { readonly ok: true; readonly output: unknown }
  | { readonly ok: false; readonly error: { readonly name: string; readonly message: string } };

/** Does the work of a step through the journal of the run, if it has one. */
export async function runWithJournal<Out>(
  { path, [journalPlace]: place }: Pick<Scope, 'path' | typeof journalPlace>,
  kind: StepInfo['kind'],
  work: () => Promise<Out>,
): Promise<Out> {
  if (!place) return work();
  const { journal, name, position } = place;
  /** Only known in the process that did the work. It says more than what was saved of it. */
  let originalError: unknown;
  let recorded: Promise<StepRecord> | undefined;
  // Once in this process, also when a platform could not save it and tries again.
  const workToRecord = () =>
    (recorded ??= work().then(
      (output) => ({ ok: true, output }),
      (error: unknown) => {
        originalError = error;
        return { ok: false, error: describeError(error, path) };
      },
    ));
  let record: StepRecord;
  try {
    record = trustOutputType(await journal.record({ name, position, kind }, workToRecord));
  } catch (error) {
    throw toFlowError(error, path);
  }
  if (record.ok) return trustOutputType(record.output);
  throw originalError ?? toFlowError(restoreError(record.error), path);
}

/** The path is added again when the error is restored, unless the error says more than that. */
function describeError(error: unknown, path: readonly string[]) {
  const { cause, message, path: errorPath, undoErrors } = toFlowError(error, path);
  if (errorPath.length > path.length || undoErrors.length > 0) return { name: 'FlowError', message };
  return { name: cause instanceof Error ? cause.name : 'Error', message: messageOf(cause) };
}

const restoreError = ({ name, message }: { readonly name: string; readonly message: string }) =>
  Object.assign(new Error(message), { name });

/** The one place where a value comes from outside the types, such as an output that was saved. */
export const trustOutputType = <Out>(output: unknown) => output as Out;
