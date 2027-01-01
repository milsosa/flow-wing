// Lets a run that is carried on go the same way as before, also when its steps run at once. For platforms and stores that give
// saved outputs back in any order. Works with any `saveWith`.
import type { SaveWith } from 'flow-wing';

interface Call {
  /** `asking`: we don't know yet whether the step is saved. `saved`: it is. `working`: it isn't. `done`: it has to be saved now. */
  state: 'asking' | 'saved' | 'working' | 'done';
  saved?: Entry;
  end: () => void;
  /** It's its turn. */
  ending?: boolean;
}
interface Entry {
  readonly output?: unknown;
  readonly error?: string;
  /** How many steps had ended by then, with this one. */
  readonly ended: number;
  /** How many steps had been called by then. */
  readonly called: number;
}

export interface ReplayOptions {
  readonly signal?: AbortSignal;
  /**
   * How many steps of this run are saved already, if the platform can tell. Needed when a flow has a race with something that isn't a
   * step, such as a `timeout` around a flow: no other step ends before these are back.
   */
  readonly savedSteps?: number;
}

/**
 * Steps end one at a time, and each is saved with its place in that order. When the run is carried on, the saved steps end in the same
 * order, and not before the flow has called as many steps as then. So whatever a flow does next, it does again.
 *
 * The signal counts only when all saved steps are back. Otherwise a flow would stop before it knows what it has to undo.
 * @example placeOrder(order, { context, ...replayInOrder((name, work) => DBOS.runStep(work, { name }), { signal }) })
 */
export function replayInOrder(
  saveWith: SaveWith,
  { signal, savedSteps = 0 }: ReplayOptions = {},
): { saveWith: SaveWith; signal: AbortSignal } {
  const calls = new Set<Call>();
  const heldSignal = new AbortController();
  let called = 0;
  let ended = 0;
  let someoneEnds = false;
  /** How many saved steps have come back. */
  let back = 0;
  let stillSaved = savedSteps;

  const next = () => {
    const open = [...calls];
    if (someoneEnds || open.some(({ state }) => state === 'asking')) return;
    const saved = open.filter(({ state }) => state === 'saved').sort((a, b) => a.saved!.ended - b.saved!.ended)[0];
    if (!saved && back >= stillSaved && open.some(({ state }) => state === 'working')) releaseSignal();
    const call = saved ?? (back < stillSaved ? undefined : open.find(({ state }) => state === 'done'));
    if (!call || (saved && called < saved.saved!.called)) return;
    someoneEnds = call.ending = true;
    call.end();
  };
  const releaseSignal = () => {
    if (!signal || heldSignal.signal.aborted) return;
    if (signal.aborted) heldSignal.abort(signal.reason);
    else signal.addEventListener('abort', () => heldSignal.abort(signal.reason), { once: true });
  };
  const turnOf = (call: Call, state: 'saved' | 'done') =>
    new Promise<void>((resolve) => {
      Object.assign(call, { state, end: resolve });
      next();
    });

  const saveInOrder: SaveWith = async (name, work) => {
    const call: Call = { state: 'asking', end: () => {} };
    calls.add(call);
    called++;
    try {
      const entry = (await saveWith(name, async () => {
        call.state = 'working';
        next();
        const outcome = await work().then(
          (output) => ({ output }),
          (error: Error) => ({ error: error.message }),
        );
        await turnOf(call, 'done');
        return { ...outcome, ended: ++ended, called };
      })) as Entry;
      if (call.state === 'asking') {
        call.saved = entry;
        await turnOf(call, 'saved');
        back++;
        ended = entry.ended;
      }
      if (entry.error !== undefined) throw new Error(entry.error);
      return entry.output;
    } catch (error) {
      // The platform refuses to carry on, so don't wait for what will never come
      if (call.state === 'asking') stillSaved = 0;
      throw error;
    } finally {
      calls.delete(call);
      // The flow first has the time to call what follows from this step
      setImmediate(() => {
        if (call.ending) someoneEnds = false;
        next();
      });
    }
  };
  return { saveWith: saveInOrder, signal: heldSignal.signal };
}

/**
 * Starts no other step after a cancel, and the flow undoes what it did. Saved steps still come back, so none of them is forgotten.
 * For platforms that keep the order themselves. Unlike `replayInOrder`, it lets a step that already runs end.
 */
export const stopWhenCancelled =
  (saveWith: SaveWith, signal: AbortSignal): SaveWith =>
  (name, work) =>
    saveWith(name, async () => {
      if (!name.split(' > ').at(-1)!.startsWith('undo ')) signal.throwIfAborted();
      return work();
    });
