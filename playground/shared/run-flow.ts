// The part of the app that is the same on every platform: runs a flow, with its steps saved by the platform.
import type { SaveWith } from 'flow-wing';
import { first, flowFor, type Services } from './flows.ts';
import { replayInOrder, stopWhenCancelled } from './replay-in-order.ts';
import { checkPlaces, flowOfRun } from './versions.ts';

/** What the tests give to the app. */
export interface AppSettings {
  readonly WORLD: string;
  /** Which code is deployed: `first`, or one of the changes. */
  readonly DEPLOYED: string;
  /**
   * How a run finds out that the code has changed. `none`: the platform is on its own. `version`: the run saves the version that it
   * started with, and the app still has the old flow. `gone`: the same, but the app doesn't have the old flow any more. `places`: someone changed the flow but not its version.
   */
  readonly GUARD: 'none' | 'version' | 'gone' | 'places';
}

export interface Start {
  readonly id: string;
  /** `order` or `trip`. */
  readonly kind: string;
}

/** `anyOrder`: the platform can give saved outputs back in another order than before. */
export async function runFlow(
  { id, kind }: Start,
  settings: AppSettings,
  saveInPlatform: SaveWith,
  { anyOrder = false, savedSteps = 0 } = {},
): Promise<string> {
  const { WORLD, DEPLOYED, GUARD } = settings;
  const context: Services = {
    async call(what) {
      const answer = await fetch(`${WORLD}/call?${new URLSearchParams({ run: id, what })}`);
      if (!answer.ok) throw new Error(await answer.text());
      return answer.text();
    },
  };
  const cancelled = (await (await fetch(`${WORLD}/cancelled?run=${id}`)).json()) as boolean;
  const signal = cancelled ? AbortSignal.abort(new Error('the customer cancelled')) : new AbortController().signal;
  // `WITHOUT_ORDER` shows what happens without it
  const inOrder = anyOrder && !process.env.WITHOUT_ORDER;
  const saveWith = GUARD === 'places' ? checkPlaces(saveInPlatform) : saveInPlatform;
  const options = {
    context,
    ...(inOrder ? replayInOrder(saveWith, { signal, savedSteps }) : { saveWith: stopWhenCancelled(saveWith, signal) }),
  };
  const deployed = flowFor(kind, DEPLOYED);

  if (GUARD === 'none' || GUARD === 'places') return deployed(undefined, options);
  const versions: Record<number, typeof first> =
    kind === 'trip' || DEPLOYED === 'first' ? { 1: deployed } : { 1: first, 2: deployed };
  if (GUARD === 'gone' && versions[2]) delete versions[1];
  const flow = await flowOfRun(versions, saveInPlatform);
  return flow(undefined, options);
}
