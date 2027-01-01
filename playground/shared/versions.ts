// How a run that is carried on keeps the flow that it started with. Works with any `saveWith`.
import type { Flow, RunOptions, SaveWith } from 'flow-wing';

/**
 * Makes one flow out of its versions. A new run gets the newest, and a run that is carried on gets the one that it started with.
 * @example
 * const placeOrder = withVersions({ 1: placeOrderV1, 2: placeOrderV2 });
 * await placeOrder(order, { context, saveWith });
 */
export function withVersions<In, Out, Context>(versions: Record<number, Flow<In, Out, Context>>) {
  const newest = Math.max(...Object.keys(versions).map(Number));
  return async (input: In, options: RunOptions<Context>): Promise<Out> => {
    const version = options.saveWith ? ((await options.saveWith('version', async () => newest)) as number) : newest;
    const flow = versions[version];
    if (!flow)
      throw new Error(`This run started with version ${version} of the flow, which the app doesn't have any more`);
    return flow(input, options);
  };
}

/**
 * Stops a run when a step that it has done is another one now. For platforms that find a saved step by its name only, and would
 * run a renamed step again. It saves each step under its place, and its name next to the output. The flow has to call its steps in
 * the same order again, which `replayInOrder` takes care of.
 */
export function stopIfStepsChanged(saveWith: SaveWith): SaveWith {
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
