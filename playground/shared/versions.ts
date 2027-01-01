// How a run that is carried on finds the flow that it started with. Works with any `saveWith`.
import type { SaveWith } from 'flow-wing';

/**
 * Gives a new run the newest version of a flow, and a run that is carried on the version that it started with.
 * @example const placeOrder = await flowOfRun({ 1: placeOrderV1, 2: placeOrderV2 }, saveWith);
 */
export async function flowOfRun<Flow>(versions: Record<number, Flow>, saveWith: SaveWith): Promise<Flow> {
  const newest = Math.max(...Object.keys(versions).map(Number));
  const version = (await saveWith('version', async () => newest)) as number;
  const flow = versions[version];
  if (!flow)
    throw new Error(`This run started with version ${version} of the flow, which the app doesn't have any more`);
  return flow;
}

/**
 * Stops a run when a step that it has done is another one now. For platforms that find a saved step by its name only, and would
 * run a renamed step again. It saves each step under its place, and its name next to the output. The flow has to call its steps in
 * the same order again, which `replayInOrder` takes care of.
 */
export function checkPlaces(saveWith: SaveWith): SaveWith {
  let place = 0;
  let changed: Error | undefined;
  return async (name, work) => {
    // From here on nothing runs, not even an undo: this code doesn't know what the run has done
    if (changed) throw changed;
    const saved = (await saveWith(`step ${++place}`, async () => ({ name, output: await work() }))) as Saved;
    if (saved.name !== name) {
      changed ??= new Error(
        `The flow has changed since this run started: it did "${saved.name}", and now it is "${name}"`,
      );
    }
    if (changed) throw changed;
    return saved.output;
  };
}
interface Saved {
  readonly name: string;
  readonly output?: unknown;
}
