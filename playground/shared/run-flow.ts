// The part of the app that is the same on every platform: runs a flow, with the journal that the platform gives it.
import type { Journal } from '@flow-wing/core';
import { flowFor, type Services } from './flows.ts';

/** What the tests give to the app. */
export interface AppSettings {
  readonly WORLD: string;
  /** Which code is deployed: `first`, or one of the changes. */
  readonly DEPLOYED: string;
}

export interface Start {
  readonly id: string;
  /** `order` or `trip`. */
  readonly kind: string;
}

export async function runFlow(
  { id, kind }: Start,
  { WORLD, DEPLOYED }: AppSettings,
  journal: Journal,
): Promise<string> {
  const context: Services = {
    async call(what) {
      const answer = await fetch(`${WORLD}/call?${new URLSearchParams({ run: id, what })}`);
      if (!answer.ok) throw new Error(await answer.text());
      return answer.text();
    },
  };
  const cancelled = (await (await fetch(`${WORLD}/cancelled?run=${id}`)).json()) as boolean;
  const signal = cancelled ? AbortSignal.abort(new Error('the customer cancelled')) : undefined;
  return flowFor(kind, DEPLOYED)(undefined, { context, journal, signal: signal ?? new AbortController().signal });
}
