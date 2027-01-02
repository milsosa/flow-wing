import { FlowError, messageOf, toFlowError } from '../errors.ts';
import type { Journal, JournalStep, RunOptions } from '../types/flow.ts';
import type { StepInfo, StepReplay } from '../types/hooks.ts';
import type { Scope } from '../types/step.ts';
import type { CancelScope } from './cancel.ts';
import { cancellers, journalPlace, markOf, outerFlowHasEnded } from './marks.ts';
import type { Marks } from './marks.ts';
import { untilAborted } from './until-aborted.ts';

export interface JournalPlace extends Pick<JournalStep, 'name' | 'position'> {
  /** Missing when nothing is saved. Its steps are counted anyway, for their idempotency keys. */
  readonly journal: Journal | undefined;
  readonly idempotencyKey: string;
  /** How often it called each step so far. */
  readonly callCounts: Map<string, number>;
  /** How many calls that is together. */
  calls: number;
}

type PlaceInRun = Marks & Pick<Scope, 'id' | 'path'>;

/** Whether its steps are saved. Then a cancelled flow still gets back the steps that are, and only new work is refused. */
export const hasJournal = (scope: Marks) => markOf(scope, journalPlace)?.journal !== undefined;

/**
 * The name of a step in paths. Without one of its own it is "step", but not in a run with a journal: when the code changes while a run
 * is open, one such step would get back the output of another.
 */
export function stepNameIn(scope: Marks & Pick<Scope, 'path'>, ownName: string): string {
  if (ownName) return ownName;
  const name = 'step';
  if (!hasJournal(scope)) return name;
  const message = "a run with a journal needs a name for each step: use a named function, or named('loadUser', fn)";
  throw new FlowError([...scope.path, name], new TypeError(message));
}

/**
 * Decides the id of a run. A journal brings its own, so that idempotency keys stay the same after a crash. An `id` option
 * next to it has to match.
 */
export function runIdOf(
  { id, journal }: Pick<Partial<RunOptions<unknown>>, 'id' | 'journal'>,
  path: readonly string[],
): string {
  if (!journal) return id ?? crypto.randomUUID();
  if (!journal.id) {
    const message = 'a journal needs the id of its run, the one that the platform gives it';
    throw new FlowError(path, new TypeError(message));
  }
  if (id !== undefined && id !== journal.id) {
    throw new FlowError(path, new TypeError(`the run has the id '${id}', but its journal is for '${journal.id}'`));
  }
  return journal.id;
}

/** The place of a whole run, around its first flow. A flow that a step calls by hand counts as one more call of that step. */
export function startJournal(journal: Journal | undefined, scope: PlaceInRun): JournalPlace {
  const { id, path } = scope;
  const outer = markOf(scope, journalPlace);
  return {
    journal,
    name: path.join(' > '),
    position: '',
    idempotencyKey: outer?.idempotencyKey ?? [id, ...path].join(' > '),
    callCounts: outer?.callCounts ?? new Map(),
    calls: 0,
  };
}

/**
 * Gives a step that is called now its place, inside the step around it, so that no two get the same one. Only the calls of that one
 * step are counted, or the place would depend on how fast other steps are, and a run would carry on with the outputs of others.
 */
export function nextPlace(scope: PlaceInRun, label: string): JournalPlace {
  // A scope that someone made by hand has no place yet.
  const outer = markOf(scope, journalPlace) ?? startJournal(undefined, scope);
  const count = (outer.callCounts.get(label) ?? 0) + 1;
  outer.callCounts.set(label, count);
  outer.calls++;
  const ownName = count === 1 ? label : `${label} #${count}`;
  return {
    journal: outer.journal,
    name: inside(outer.name, ' > ', ownName),
    position: inside(outer.position, '.', `${outer.calls}`),
    idempotencyKey: `${outer.idempotencyKey} > ${ownName}`,
    callCounts: new Map(),
    calls: 0,
  };
}

const inside = (outer: string, separator: string, own: string) => (outer ? `${outer}${separator}${own}` : own);

/** What a journal saves of a step: how it ended, as plain data. */
type StepRecord = { readonly ok: true; readonly output: unknown } | FailureRecord;
interface FailureRecord {
  readonly ok: false;
  readonly error: { readonly name: string; readonly message: string };
  /** It was cancelled before it could start. */
  readonly neverStarted?: true;
  /** It was cancelled because the flow around it ended first, such as the slower one in a race. */
  readonly unneeded?: true;
  /** It was cancelled by this one of its `cancellers`. The first one is the run. */
  readonly cancelledBy?: number | undefined;
}

/** A step could not start any more, because it was cancelled already. So there is nothing to undo. */
export class NeverStarted extends FlowError {}

/** A step did its work, but the flow around it ended while that was being saved. So it fails like any step that is cut short. */
export class EndedTooLate extends FlowError {
  /** What its undo needs. */
  readonly output: unknown;

  constructor(path: readonly string[], cause: unknown, output: unknown) {
    super(path, cause);
    this.output = output;
  }
}

type JournalScope = CancelScope & Pick<Scope, 'path'>;

/** Does the work of a step through the journal of the run, if it has one. */
export async function runWithJournal<Out>(
  { journal, name, position }: JournalPlace,
  scope: JournalScope,
  kind: StepInfo['kind'],
  work: () => Promise<Out>,
  onReplay: (result: StepReplay) => void,
): Promise<Out> {
  const { path } = scope;
  if (!journal) return work();
  /** Only known in the process that did the work. It says more than what was saved of it. */
  let originalError: unknown;
  let recorded: Promise<StepRecord> | undefined;
  // Once in this process, also when a platform could not save it and tries again.
  const workToRecord = () =>
    (recorded ??= (async () => {
      if (scope.signal.aborted) throw new NeverStarted(path, scope.signal.reason);
      return work();
    })().then(
      (output) => ({ ok: true, output }),
      (error: unknown) => {
        originalError = error;
        return recordFailure(error, scope);
      },
    ));
  let record: StepRecord;
  try {
    record = trustOutputType(await journal.record({ name, position, kind }, workToRecord));
  } catch (error) {
    throw toFlowError(error, path);
  }
  if (record.ok) {
    if (recorded) throwIfEndedTooLate(record.output, scope);
    else onReplay({ ok: true, value: record.output });
    return trustOutputType(record.output);
  }
  if (originalError) throw originalError;
  const cause = restoreError(record.error);
  const error = record.neverStarted ? new NeverStarted(path, cause) : toFlowError(cause, path);
  await cancelAgain(record, scope, error.cause);
  onReplay({ ok: false, error });
  throw error;
}

function throwIfEndedTooLate(output: unknown, scope: JournalScope) {
  if (markOf(scope, outerFlowHasEnded)?.()) throw new EndedTooLate(scope.path, scope.signal.reason, output);
}

function recordFailure(error: unknown, scope: JournalScope): FailureRecord {
  const neverStarted = error instanceof NeverStarted && { neverStarted: true as const };
  const failure = { ok: false, error: describeError(error, scope.path), ...neverStarted } as const;
  if (!scope.signal.aborted) return failure;
  if (markOf(scope, outerFlowHasEnded)?.()) return { ...failure, unneeded: true };
  // The outermost one, because it also cancels the ones inside it.
  return { ...failure, cancelledBy: markOf(scope, cancellers)?.findIndex(({ signal }) => signal.aborted) };
}

/** Brings a step that was cancelled back to where it was. Otherwise its flow could carry on, as if the step had only failed. */
async function cancelAgain({ unneeded, cancelledBy }: FailureRecord, scope: JournalScope, reason: unknown) {
  if (unneeded) await untilCancelledAgain(scope.signal);
  // There is none if the timeout was taken out of the code since then.
  markOf(scope, cancellers)
    ?.find((_, i) => i === cancelledBy)
    ?.abort(reason);
}

/** A step that lost a race before the crash must not win now, only because its failure is known already. */
const untilCancelledAgain = (signal: AbortSignal) => untilAborted(new Promise<never>(() => {}), signal).catch(() => {});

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
