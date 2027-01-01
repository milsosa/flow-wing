import { FlowError, messageOf, toFlowError } from '../errors.ts';
import type { Journal, JournalStep } from '../types/flow.ts';
import type { StepInfo, StepReplay } from '../types/hooks.ts';
import type { Scope } from '../types/step.ts';
import { cancellers, outerFlowHasEnded } from './cancel.ts';
import { untilAborted } from './until-aborted.ts';

/** Where a scope keeps its place in the journal of the run. */
export const journalPlace = Symbol('journalPlace');
export interface JournalPlace extends Pick<JournalStep, 'name' | 'position'> {
  /** Missing when nothing is saved. Its steps are counted anyway, for their idempotency keys. */
  readonly journal: RunJournal | undefined;
  /** Whether it's part of a run with a journal, also in a flow that a step calls by hand, which isn't saved on its own. */
  readonly isInSavedRun: boolean;
  readonly idempotencyKey: string;
  /** How often it called each step so far. */
  readonly callCounts: Map<string, number>;
  /** How many calls that is together. */
  calls: number;
}

/**
 * The journal of one run. When it fails, nobody knows what was saved, so the run ends as in a crash, and carries on when it starts
 * again: all that is running is cancelled, nothing else can start, no undo either, and nothing more is saved.
 */
export class RunJournal {
  private readonly journal: Journal;
  /** Cancels the run. */
  private readonly canceller: AbortController;
  private readonly failure = new AbortController();

  constructor(journal: Journal, canceller: AbortController) {
    this.journal = journal;
    this.canceller = canceller;
  }

  throwIfFailed() {
    this.failure.signal.throwIfAborted();
  }

  /** Like the `record` of the journal. */
  async record(step: JournalStep, work: () => Promise<unknown>, path: readonly string[]): Promise<unknown> {
    this.throwIfFailed();
    const workToSave = async () => {
      const result = await work();
      this.throwIfFailed(); // or a step that was cut short by that would not run again
      return result;
    };
    try {
      return await untilAborted((async () => this.journal.record(step, workToSave))(), this.failure.signal);
    } catch (cause) {
      const error = toFlowError(cause, path);
      this.failure.abort(error); // only the first one counts
      this.canceller.abort(this.failure.signal.reason);
      throw this.failure.signal.reason;
    }
  }

  /** Ends the run with the error of the journal if it failed, whatever the flow made of it. */
  async endRun<Out>(output: Promise<Out>): Promise<Out> {
    await Promise.allSettled([output]);
    this.throwIfFailed();
    return output;
  }
}

type PlaceInRun = Pick<Scope, 'id' | 'path' | typeof journalPlace>;

export const isInSavedRun = (scope: Pick<Scope, typeof journalPlace>) => scope[journalPlace]?.isInSavedRun ?? false;

/** The place of a whole run, around its first flow. A flow that a step calls by hand counts as one more call of that step. */
export const startJournal = (
  journal: RunJournal | undefined,
  { id, path, [journalPlace]: outer }: PlaceInRun,
): JournalPlace => ({
  journal,
  isInSavedRun: journal !== undefined || isInSavedRun({ [journalPlace]: outer }),
  name: path.join(' > '),
  position: '',
  idempotencyKey: outer?.idempotencyKey ?? [id, ...path].join(' > '),
  callCounts: outer?.callCounts ?? new Map(),
  calls: 0,
});

/**
 * Gives a step that is called now its place, inside the step around it, so that no two get the same one. Only the calls of that one
 * step are counted, or the place would depend on how fast other steps are, and a run would carry on with the outputs of others.
 */
export function nextPlace(scope: PlaceInRun, label: string): JournalPlace {
  // A scope that someone made by hand has no place yet.
  const outer = scope[journalPlace] ?? startJournal(undefined, scope);
  const count = (outer.callCounts.get(label) ?? 0) + 1;
  outer.callCounts.set(label, count);
  outer.calls++;
  const ownName = count === 1 ? label : `${label} #${count}`;
  return {
    journal: outer.journal,
    isInSavedRun: outer.isInSavedRun,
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
  /** It was cancelled because the flow around it ended first, such as the slower one in a race. */
  readonly unneeded?: true;
  /** It was cancelled by this one of its `cancellers`. The first one is the run. */
  readonly cancelledBy?: number | undefined;
}

/** A step did its work, but the flow around it ended while that was being saved. So it fails like any step that is cut short. */
export class EndedTooLate extends FlowError {
  /** What its undo needs. */
  readonly output: unknown;

  constructor(path: readonly string[], cause: unknown, output: unknown) {
    super(path, cause);
    this.output = output;
  }
}

type JournalScope = Pick<Scope, 'path' | 'signal' | typeof outerFlowHasEnded | typeof cancellers>;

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
    (recorded ??= work().then(
      (output) => ({ ok: true, output }),
      (error: unknown) => {
        originalError = error;
        return recordFailure(error, scope);
      },
    ));
  const record: StepRecord = trustOutputType(await journal.record({ name, position, kind }, workToRecord, path));
  if (record.ok) {
    if (!recorded) onReplay({ ok: true, value: record.output });
    else if (scope[outerFlowHasEnded]?.()) throw new EndedTooLate(path, scope.signal.reason, record.output);
    return trustOutputType(record.output);
  }
  if (originalError) throw originalError;
  const error = toFlowError(restoreError(record.error), path);
  await cancelAgain(record, scope, error.cause);
  onReplay({ ok: false, error });
  throw error;
}

function recordFailure(error: unknown, scope: JournalScope): FailureRecord {
  const failure = { ok: false, error: describeError(error, scope.path) } as const;
  if (!scope.signal.aborted) return failure;
  if (scope[outerFlowHasEnded]?.()) return { ...failure, unneeded: true };
  // The outermost one, because it also cancels the ones inside it.
  return { ...failure, cancelledBy: scope[cancellers]?.findIndex(({ signal }) => signal.aborted) };
}

/** Brings a step that was cancelled back to where it was. Otherwise its flow could carry on, as if the step had only failed. */
async function cancelAgain({ unneeded, cancelledBy }: FailureRecord, scope: JournalScope, reason: unknown) {
  if (unneeded) await untilCancelledAgain(scope.signal);
  // There is none if the timeout was taken out of the code since then.
  scope[cancellers]?.find((_, i) => i === cancelledBy)?.abort(reason);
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
